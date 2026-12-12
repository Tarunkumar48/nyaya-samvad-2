/* Data layer. AWS mode: Amazon Cognito sign-in + API Gateway/Lambda.
   Demo mode: the same API and the same access rules, run in the browser on SAMPLE data. */
(function () {
  "use strict";
  const cfg = window.NS_CONFIG || { mode: "demo" };
  const AWS_MODE = cfg.mode === "aws" && !!cfg.apiUrl;
  const store = {
    get(k, s) { try { return JSON.parse((s || sessionStorage).getItem(k)); } catch (e) { return null; } },
    set(k, v, s) { try { (s || sessionStorage).setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
    del(k, s) { try { (s || sessionStorage).removeItem(k); } catch (e) { /* ignore */ } },
  };
  let memorySession = null;
  const Session = {
    get() { return store.get("ns.session") || memorySession; },
    set(s) { memorySession = s; store.set("ns.session", s); },
    clear() { memorySession = null; store.del("ns.session"); },
  };

  function nowIso() { return new Date().toISOString().replace(/\.\d{3}Z$/, "Z"); }
  function uid() { return Math.random().toString(36).slice(2, 12); }
  class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

  /* ------------------------------------------------------------ AWS adapter */
  const AwsApi = {
    async login(username, password) {
      const res = await fetch("https://cognito-idp." + cfg.region + ".amazonaws.com/", {
        method: "POST",
        headers: { "Content-Type": "application/x-amz-json-1.1", "X-Amz-Target": "AWSCognitoIdentityProviderService.InitiateAuth" },
        body: JSON.stringify({ AuthFlow: "USER_PASSWORD_AUTH", ClientId: cfg.clientId, AuthParameters: { USERNAME: username, PASSWORD: password } }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, data.__type && data.__type.includes("NotAuthorized") ? "Incorrect user ID or password." : (data.message || "Sign-in failed."));
      if (data.ChallengeName === "NEW_PASSWORD_REQUIRED") return { challenge: data.ChallengeName, session: data.Session, username };
      if (data.ChallengeName) throw new ApiError(400, "This account needs an additional sign-in step. Please contact the Registry.");
      return AwsApi.finishLogin(data.AuthenticationResult);
    },
    async completeNewPassword(username, newPassword, challengeSession) {
      const res = await fetch("https://cognito-idp." + cfg.region + ".amazonaws.com/", {
        method: "POST",
        headers: { "Content-Type": "application/x-amz-json-1.1", "X-Amz-Target": "AWSCognitoIdentityProviderService.RespondToAuthChallenge" },
        body: JSON.stringify({ ChallengeName: "NEW_PASSWORD_REQUIRED", ClientId: cfg.clientId, Session: challengeSession,
          ChallengeResponses: { USERNAME: username, NEW_PASSWORD: newPassword } }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, (data.message || "The new password was not accepted.").replace(/^Password does not conform to policy: /, "Password: "));
      return AwsApi.finishLogin(data.AuthenticationResult);
    },
    async finishLogin(result) {
      Session.set({ token: result.IdToken, expires: Date.now() + result.ExpiresIn * 1000 });
      const me = await AwsApi.req("GET", "/me");
      const session = Object.assign(Session.get(), me);
      Session.set(session);
      return session;
    },
    async req(method, path, body, auth) {
      const s = Session.get();
      const headers = { "Content-Type": "application/json" };
      if (auth !== false) {
        if (!s || !s.token || s.expires < Date.now()) { Session.clear(); throw new ApiError(401, "Your session has expired. Please sign in again."); }
        headers.Authorization = "Bearer " + s.token;
      }
      const res = await fetch(cfg.apiUrl.replace(/\/$/, "") + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) { Session.clear(); throw new ApiError(401, "Your session has expired. Please sign in again."); }
      if (!res.ok) throw new ApiError(res.status, data.error || "Request failed.");
      return data;
    },
    announcements() { return AwsApi.req("GET", "/public/announcements", null, false).then((d) => d.announcements); },
    listCases() { return AwsApi.req("GET", "/cases").then((d) => d.cases); },
    getCase(cnr) { return AwsApi.req("GET", "/cases/" + cnr); },
    createCase(p) { return AwsApi.req("POST", "/cases", p); },
    savePreparation(cnr, p) { return AwsApi.req("POST", "/cases/" + cnr + "/preparation", p); },
    fileCase(cnr) { return AwsApi.req("POST", "/cases/" + cnr + "/file"); },
    sendMessage(cnr, text) { return AwsApi.req("POST", "/cases/" + cnr + "/messages", { text }); },
    recordProceeding(cnr, p) { return AwsApi.req("POST", "/cases/" + cnr + "/proceedings", p); },
    issueOrder(cnr, p) { return AwsApi.req("POST", "/cases/" + cnr + "/orders", p); },
    explainOrder(cnr, oid) { return AwsApi.req("POST", "/cases/" + cnr + "/orders/" + oid + "/explain"); },
    createRequest(cnr, p) { return AwsApi.req("POST", "/cases/" + cnr + "/requests", p); },
    updateRequest(cnr, rid, status) { return AwsApi.req("POST", "/cases/" + cnr + "/requests/" + rid, { status }); },
    async uploadDocument(cnr, file, meta) {
      const created = await AwsApi.req("POST", "/cases/" + cnr + "/documents", Object.assign({ name: file.name, contentType: file.type || "application/octet-stream" }, meta));
      const put = await fetch(created.uploadUrl, { method: "PUT", headers: { "Content-Type": created.contentType }, body: file });
      if (!put.ok) throw new ApiError(put.status, "The file could not be uploaded.");
      return created;
    },
    async openDocument(cnr, did) {
      const win = window.open("", "_blank"); /* opened during the click so pop-up blockers allow it */
      try {
        const d = await AwsApi.req("GET", "/cases/" + cnr + "/documents/" + did);
        if (win) { win.opener = null; win.location = d.url; } else { window.location.href = d.url; }
        return { opened: true };
      } catch (e) { if (win) win.close(); throw e; }
    },
    ackNotice(cnr, nid) { return AwsApi.req("POST", "/cases/" + cnr + "/notices/" + nid + "/ack"); },
    registryUpdate(cnr, p) { return AwsApi.req("POST", "/cases/" + cnr + "/registry", p); },
    audit(cnr) { return AwsApi.req("GET", "/cases/" + cnr + "/audit").then((d) => d.audit); },
    postAnnouncement(p) { return AwsApi.req("POST", "/announcements", p); },
    publicCase(cnr) { return AwsApi.req("GET", "/public/case/" + encodeURIComponent(cnr), null, false); },
    addMember(cnr, p) { return AwsApi.req("POST", "/cases/" + cnr + "/members", p); },
    frameIssues(cnr, issues) { return AwsApi.req("POST", "/cases/" + cnr + "/issues", { issues }); },
    addWitness(cnr, p) { return AwsApi.req("POST", "/cases/" + cnr + "/witnesses", p); },
    witnessStatus(cnr, wid, status) { return AwsApi.req("POST", "/cases/" + cnr + "/witnesses/" + wid, { status }); },
    recordJudgment(cnr, p) { return AwsApi.req("POST", "/cases/" + cnr + "/judgment", p); },
    recordAppeal(cnr, p) { return AwsApi.req("POST", "/cases/" + cnr + "/appeal", p); },
    requestLegalAid(cnr, reason) { return AwsApi.req("POST", "/cases/" + cnr + "/legal-aid", { reason }); },
    listLegalAid() { return AwsApi.req("GET", "/legal-aid").then((d) => d.requests); },
    decideLegalAid(rid, p) { return AwsApi.req("POST", "/legal-aid/" + rid, p); },
    listUsers(role) { return AwsApi.req("GET", "/users" + (role ? "?role=" + encodeURIComponent(role) : "")).then((d) => d.users); },
    createUser(p) { return AwsApi.req("POST", "/users", p); },
    alerts() { return AwsApi.req("GET", "/alerts"); },
    readAlerts() { return AwsApi.req("POST", "/alerts/read"); },
    translate(text, target) { return AwsApi.req("POST", "/translate", { text, target }); },
    ask(cnr, p) { return AwsApi.req("POST", "/cases/" + cnr + "/ask", p); },
  };

  /* ------------------------------------------------------------ Demo adapter */
  const JUDGE = "Judge", ADVOCATE = "Advocate", LITIGANT = "Litigant", REGISTRY = "Registry";
  const DEMO_KEY = "ns.demo.v2";
  function isoDay(offset) { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + Number(offset)); return d.toISOString().slice(0, 10); }
  function stamp(offset, i) { return isoDay(offset) + "T10:" + String(30 + ((i || 0) % 29)).padStart(2, "0") + ":00Z"; }
  function fill(text) { return String(text || "").replace(/\{d:([+-]?\d+)\}/g, (_, n) => isoDay(n)); }

  function buildDemo() {
    const S = window.NS_SAMPLE;
    const users = {};
    S.users.forEach((u) => { users[u.id] = { uid: u.id, name: u.name, role: u.role }; });
    const cases = {};
    S.cases.forEach((c) => {
      const last = c.events.filter((e) => e.reason).pop();
      cases[c.cnr] = {
        meta: {
          cnr: c.cnr, title: c.title, caseType: c.caseType, court: c.court, filedOn: isoDay(c.filedOn), stage: c.stage,
          nextHearing: c.nextHearing === null ? null : isoDay(c.nextHearing), adjournments: c.adjournments, parties: c.parties,
          members: c.members.map((m) => Object.assign({ name: users[m.uid].name }, m)), scrutiny: c.scrutiny, service: c.service,
          lastReason: last ? last.reason : "", sample: true,
          ...(c.issues ? { issues: c.issues } : {}),
          ...(c.outcome ? { outcome: { result: c.outcome.result, decree: c.outcome.decree, at: isoDay(c.outcome.day) } } : {}),
          ...(c.execution ? { execution: { cnr: c.execution.cnr, filedOn: isoDay(c.execution.day) } } : {}),
          ...(c.linkedCnr ? { linkedCnr: c.linkedCnr } : {}),
        },
        witnesses: (c.witnesses || []).map((w) => Object.assign({ by: "sample", at: stamp(-10) }, w)),
        legalAid: [],
        events: c.events.map((e, i) => Object.assign({ text: fill(e.text), stage: e.stage, at: stamp(e.day, i), by: "sample" }, e.reason ? { reason: e.reason } : {})),
        orders: c.orders.map((o) => ({ id: o.id, title: o.title, text: fill(o.text), at: stamp(o.day), by: "judge1", explanation: fill(o.explanation), explanationBy: o.explanation ? "Sample explanation" : "", ...(o.kind ? { kind: o.kind } : {}) })),
        notices: c.notices.map((n) => ({ id: n.id, text: fill(n.text), at: stamp(n.day), by: "judge1", acks: Object.fromEntries(Object.entries(n.acks || {}).map(([k, d]) => [k, stamp(d)])) })),
        documents: c.documents.map((d) => ({ id: d.id, name: d.name, docType: d.docType, visibility: d.visibility, side: d.side, by: d.by, byName: users[d.by].name, at: stamp(d.day), sample: true })),
        requests: c.requests.map((r) => ({ id: r.id, side: r.side, title: r.title, due: isoDay(r.due), status: r.status, by: r.by, at: stamp(Math.min(r.due, 0) - 2) })),
        messages: c.messages.map((m, i) => ({ side: m.side, from: m.from, fromName: users[m.from].name, role: users[m.from].role, text: fill(m.text), at: stamp(m.day, i) })),
        audit: [],
      };
    });
    const announcements = S.announcements.map((a) => ({ id: a.id, title: a.title, body: fill(a.body), category: a.category, at: stamp(a.day), sample: true }));
    return { users, cases, announcements, alerts: {}, alertSeen: {}, legalAid: [], builtOn: isoDay(0) };
  }
  let demo = null;
  function db() {
    if (!demo) {
      const saved = store.get(DEMO_KEY, localStorage);
      demo = saved && saved.builtOn === isoDay(0) ? saved : buildDemo();
    }
    return demo;
  }
  function save() { store.set(DEMO_KEY, demo, localStorage); }
  function me() { const s = Session.get(); if (!s || !s.uid) throw new ApiError(401, "Please sign in."); return s; }
  function caseOr404(cnr) { const c = db().cases[cnr]; if (!c) throw new ApiError(404, "Case not found."); return c; }
  function access(c, u) {
    if (u.role === REGISTRY) { if (c.meta.filed === false) throw new ApiError(404, "Case not found."); return { side: null, private: false }; }
    const m = c.meta.members.find((x) => x.uid === u.uid);
    if (!m) throw new ApiError(403, "You are not a party to this case.");
    return { side: m.side, private: u.role === ADVOCATE || u.role === LITIGANT };
  }
  function audit(c, u, action) { c.audit.unshift({ uid: u.uid, role: u.role, action, at: nowIso() }); }
  function flags(meta, requests) {
    const f = [];
    if (meta.stage >= 6 && !["Served", "Not applicable"].includes(meta.service.status)) f.push("Non-service of summons");
    if (meta.scrutiny.status === "Defects noted") f.push("Filing defects pending");
    if (meta.adjournments >= 2) f.push("Repeated adjournments (" + meta.adjournments + ")");
    if (requests.some((r) => r.status === "Requested" && r.due < isoDay(0))) f.push("Incomplete documents");
    if (meta.lastReason === "Witness absence") f.push("Witness absence");
    return f;
  }
  const BACKGROUND_FIELDS = ["facts", "evidence", "remedies", "jurisdiction", "assessment"];
  const FILING_DOCS = [["Main pleading (plaint or petition)", ["Plaint", "Petition"]], ["Affidavit", ["Affidavit"]], ["Vakalatnama", ["Vakalatnama"]]];
  function readiness(prep, docs) {
    const bg = (prep && prep.background) || {};
    const types = new Set(docs.map((d) => d.docType));
    const items = [{ item: "Background analysis complete (facts, evidence, remedies, jurisdiction, assessment)", done: BACKGROUND_FIELDS.every((f) => String(bg[f] || "").trim()) }]
      .concat(FILING_DOCS.map(([label, kinds]) => ({ item: label + " uploaded", done: kinds.some((k) => types.has(k)) })))
      .concat([{ item: "Court fee paid", done: !!(prep && prep.courtFeePaid) }]);
    return { items, ready: items.every((i) => i.done) };
  }
  function view(c, u) {
    const v = access(c, u);
    const clone = (x) => JSON.parse(JSON.stringify(x));
    const requests = v.private ? c.requests.filter((r) => r.side === v.side) : [];
    const out = {
      case: clone(c.meta),
      events: clone(c.events).sort((a, b) => a.at.localeCompare(b.at)),
      orders: clone(c.orders).sort((a, b) => b.at.localeCompare(a.at)),
      notices: clone(c.notices).map((n) => Object.assign(n, { myAck: (n.acks || {})[u.uid] || null })).sort((a, b) => b.at.localeCompare(a.at)),
      documents: clone(c.documents.filter((d) => d.visibility === "record" || (v.private && d.side === v.side))).sort((a, b) => b.at.localeCompare(a.at)),
      requests: clone(requests).sort((a, b) => (a.due || "").localeCompare(b.due || "")),
      messages: v.private ? clone(c.messages.filter((m) => m.side === v.side)).sort((a, b) => a.at.localeCompare(b.at)) : [],
      flags: flags(c.meta, requests),
      permissions: {
        message: v.private, request: u.role === ADVOCATE, respondRequest: u.role === LITIGANT, upload: v.private,
        record: u.role === JUDGE, registry: u.role === REGISTRY, audit: u.role === JUDGE || u.role === REGISTRY, explain: false,
      },
      mySide: v.side,
    };
    out.case.filed = c.meta.filed !== false;
    const filed = out.case.filed, outcome = c.meta.outcome;
    out.witnesses = clone(c.witnesses || []).sort((a, b) => (a.side + a.at).localeCompare(b.side + b.at));
    out.legalAid = v.private ? clone((c.legalAid || []).filter((r) => r.side === v.side)) : [];
    Object.assign(out.permissions, {
      file: u.role === ADVOCATE && !filed,
      issues: u.role === JUDGE && filed,
      witnessAdd: u.role === ADVOCATE && filed,
      witnessStatus: u.role === JUDGE,
      judgment: u.role === JUDGE && filed && !outcome,
      appeal: u.role === ADVOCATE && !!outcome && !c.meta.appeal,
      execution: u.role === ADVOCATE && !!(outcome && outcome.decree) && !c.meta.execution,
      legalAid: u.role === LITIGANT,
      members: u.role === REGISTRY,
      ask: false, translate: false,
    });
    if (v.private) {
      out.preparation = clone((c.prep || {})[v.side] || null);
      out.readiness = readiness(out.preparation, c.documents.filter((d) => d.side === v.side));
    }
    return out;
  }
  function need(cond, msg) { if (!cond) throw new ApiError(403, msg || "This action is not available for your role."); }
  function required(v, name) { if (!String(v || "").trim()) throw new ApiError(400, name + " is required."); return String(v).trim(); }
  function alertUser(id, text, link) { const a = db().alerts; (a[id] = a[id] || []).unshift({ text, link: link || "", at: nowIso() }); a[id].splice(30); }
  function addNotice(c, u, text) {
    c.notices.push({ id: uid(), text, at: nowIso(), by: u.uid, acks: {} });
    c.meta.members.filter((m) => m.role === ADVOCATE || m.role === LITIGANT)
      .forEach((m) => alertUser(m.uid, "Official notice in " + c.meta.title + ": " + text, "#/case/" + c.meta.cnr + "/orders"));
  }
  const STAGE_NAMES = (window.NS_CONTENT && window.NS_CONTENT.STAGES || []).map((st) => st.title);
  const sideLabel = (meta, side) => ((meta.parties || []).find((p) => p.side === side) || {}).label || side;
  const delay = (x) => new Promise((r) => setTimeout(() => r(x), 120));

  const DemoApi = {
    demoUsers() { return Object.values(db().users); },
    async login(username) {
      const u = db().users[String(username || "").trim()];
      if (!u) throw new ApiError(401, "Unknown sample account. Use one of the sample accounts listed below.");
      Session.set(Object.assign({ demo: true }, u));
      return delay(Session.get());
    },
    announcements() { return delay(JSON.parse(JSON.stringify(db().announcements)).sort((a, b) => b.at.localeCompare(a.at))); },
    listCases() {
      const u = me();
      const out = Object.values(db().cases).filter((c) => (u.role === REGISTRY && c.meta.filed !== false) || c.meta.members.some((m) => m.uid === u.uid)).map((c) => {
        const v = view(c, u);
        const party = u.role === ADVOCATE || u.role === LITIGANT;
        return Object.assign(v.case, {
          pendingRequests: v.requests.filter((r) => r.status === "Requested").length,
          submittedRequests: v.requests.filter((r) => r.status === "Submitted").length,
          unackedNotices: party ? v.notices.filter((n) => !n.myAck).length : 0,
          partiesUnacked: v.notices.reduce((s, n) => s + c.meta.members.filter((m) => (m.role === ADVOCATE || m.role === LITIGANT) && !(n.acks || {})[m.uid]).length, 0),
          flags: v.flags, mySide: v.mySide,
        });
      });
      out.sort((a, b) => (a.nextHearing || "9999").localeCompare(b.nextHearing || "9999"));
      return delay(out);
    },
    getCase(cnr) { const u = me(); const c = caseOr404(cnr); const v = view(c, u); audit(c, u, "Viewed case"); save(); return delay(v); },
    sendMessage(cnr, text) {
      const u = me(); const c = caseOr404(cnr); const v = access(c, u);
      need(v.private, "The advocate-client channel is confidential to the advocate and the client.");
      const m = { side: v.side, from: u.uid, fromName: u.name, role: u.role, text: required(text, "Message"), at: nowIso() };
      c.messages.push(m); save(); return delay(m);
    },
    recordProceeding(cnr, p) {
      const u = me(); need(u.role === JUDGE); const c = caseOr404(cnr); access(c, u);
      const summary = required(p.summary, "Summary");
      c.meta.stage = Number(p.stage || c.meta.stage); c.meta.nextHearing = p.nextHearing || null; c.meta.lastReason = p.reason || "";
      if (p.reason) c.meta.adjournments += 1;
      c.events.push(Object.assign({ text: summary, stage: c.meta.stage, at: nowIso(), by: u.uid }, p.reason ? { reason: p.reason } : {}));
      if (p.nextHearing) addNotice(c, u, "Next date of hearing fixed on " + p.nextHearing + ". " + summary);
      audit(c, u, "Recorded proceedings"); save(); return delay({ ok: true });
    },
    issueOrder(cnr, p) {
      const u = me(); need(u.role === JUDGE); const c = caseOr404(cnr); access(c, u);
      const o = { id: uid(), title: required(p.title, "Title"), text: required(p.text, "Order text"), at: nowIso(), by: u.uid, explanation: "", explanationBy: "" };
      c.orders.push(o);
      c.events.push({ text: "Order passed: " + o.title + ".", stage: c.meta.stage, at: nowIso(), by: u.uid });
      addNotice(c, u, "Order dated " + o.at.slice(0, 10) + " uploaded: " + o.title + ".");
      audit(c, u, "Issued order"); save(); return delay(o);
    },
    explainOrder() { return Promise.reject(new ApiError(501, "Plain-language explanation uses Amazon Bedrock and is available only on the AWS deployment.")); },
    createCase(p) {
      const u = me(); need(u.role === ADVOCATE, "Only an advocate can open a case for a client.");
      const client = db().users[String(p.clientUid || "").trim()];
      if (!client || client.role !== LITIGANT) throw new ApiError(400, "No litigant account with that user ID. The Registry issues client accounts.");
      const linked = String(p.linkedCnr || "").trim().toUpperCase();
      if (linked) {
        if (p.caseType !== "Execution Petition") throw new ApiError(400, "Only an execution petition can be linked to a decree.");
        const base = caseOr404(linked);
        const mine = base.meta.members.find((m) => m.uid === u.uid);
        if (!mine || mine.role !== ADVOCATE) throw new ApiError(403, "You are not an advocate in the decree case.");
        if (!(base.meta.outcome && base.meta.outcome.decree)) throw new ApiError(400, "The linked case has no decree to execute.");
        if (!base.meta.members.some((m) => m.uid === client.uid && m.side === mine.side)) throw new ApiError(400, "The client must be your party in the decree case.");
      }
      const cnr = "NS" + (Date.now().toString(36) + uid()).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 14).padEnd(14, "0");
      db().cases[cnr] = {
        meta: {
          cnr, provisional: true, filed: false, title: required(p.title, "Title"), caseType: required(p.caseType, "Case type"), court: required(p.court, "Court"),
          filedOn: null, stage: 1, nextHearing: null, adjournments: 0, lastReason: "",
          parties: [{ side: "P", label: required(p.ourLabel, "Your client's role"), name: client.name }, { side: "R", label: required(p.otherLabel, "Opposite party's role"), name: required(p.otherName, "Opposite party") }],
          members: [{ uid: u.uid, role: ADVOCATE, side: "P", name: u.name }, { uid: client.uid, role: LITIGANT, side: "P", name: client.name }],
          scrutiny: { status: "Not filed", defects: [] }, service: { status: "Not applicable", note: "" },
        },
        events: [{ text: "Case opened by the advocate after consultation with the client.", stage: 1, at: nowIso(), by: u.uid }],
        orders: [], notices: [], documents: [], requests: [], messages: [], audit: [], witnesses: [], legalAid: [], prep: { P: { background: {}, courtFeePaid: false } },
      };
      if (linked) db().cases[cnr].meta.linkedCnr = linked;
      audit(db().cases[cnr], u, "Opened case for preparation"); save(); return delay({ cnr });
    },
    savePreparation(cnr, p) {
      const u = me(); need(u.role === ADVOCATE); const c = caseOr404(cnr); const v = access(c, u);
      if (c.meta.filed !== false) throw new ApiError(400, "The case has already been filed.");
      const bg = {}; BACKGROUND_FIELDS.forEach((f) => { bg[f] = String((p.background || {})[f] || "").trim(); });
      c.prep = c.prep || {}; c.prep[v.side] = { background: bg, courtFeePaid: !!p.courtFeePaid, updatedAt: nowIso() };
      if (BACKGROUND_FIELDS.every((f) => bg[f]) && c.meta.stage < 2) {
        c.meta.stage = 2; c.events.push({ text: "Background analysis completed. Pleadings being drafted.", stage: 2, at: nowIso(), by: u.uid });
      }
      audit(c, u, "Saved case preparation"); save(); return delay({ ok: true });
    },
    fileCase(cnr) {
      const u = me(); need(u.role === ADVOCATE, "Only the advocate files the case before the court."); const c = caseOr404(cnr); const v = access(c, u);
      if (c.meta.filed !== false) throw new ApiError(400, "The case has already been filed.");
      const docs = c.documents.filter((d) => d.side === v.side);
      const check = readiness((c.prep || {})[v.side], docs);
      if (!check.ready) throw new ApiError(400, "The case is not ready for filing. Pending: " + check.items.filter((i) => !i.done).map((i) => i.item).join("; ") + ".");
      const kinds = FILING_DOCS.reduce((a, f) => a.concat(f[1]), []);
      docs.forEach((d) => { if (kinds.includes(d.docType)) d.visibility = "record"; });
      const today = nowIso().slice(0, 10);
      const start = c.meta.caseType === "Execution Petition" ? 17 : 3;
      Object.assign(c.meta, { filed: true, filedOn: today, stage: start, scrutiny: { status: "Pending", defects: [] } });
      if (c.meta.linkedCnr && db().cases[c.meta.linkedCnr]) {
        const base = db().cases[c.meta.linkedCnr];
        Object.assign(base.meta, { stage: 17, execution: { cnr, filedOn: today } });
        base.events.push({ text: "Execution petition filed (" + cnr + ") to enforce the decree.", stage: 17, at: nowIso(), by: u.uid });
      }
      c.events.push({ text: "Case filed before the court with pleading, affidavit, vakalatnama and court fee. Awaiting Registry scrutiny.", stage: 3, at: nowIso(), by: u.uid });
      addNotice(c, u, "Case filed before the court on " + today + " by the advocate. Awaiting Registry scrutiny.");
      audit(c, u, "Filed case before the court"); save(); return delay({ ok: true });
    },
    createRequest(cnr, p) {
      const u = me(); need(u.role === ADVOCATE); const c = caseOr404(cnr); const v = access(c, u);
      const r = { id: uid(), side: v.side, title: required(p.title, "Document"), due: required(p.due, "Due date"), status: "Requested", by: u.uid, at: nowIso() };
      c.requests.push(r); save(); return delay(r);
    },
    updateRequest(cnr, rid, status) {
      const u = me(); const c = caseOr404(cnr); const v = access(c, u);
      const r = c.requests.find((x) => x.id === rid && v.private && x.side === v.side);
      if (!r) throw new ApiError(404, "Request not found.");
      const allowed = { Litigant: ["Submitted"], Advocate: ["Verified", "Requested"] }[u.role] || [];
      if (!allowed.includes(status)) throw new ApiError(400, "That status change is not allowed for your role.");
      r.status = status; save(); return delay({ ok: true });
    },
    uploadDocument(cnr, file, meta) {
      const u = me(); const c = caseOr404(cnr); const v = access(c, u); need(v.private);
      const d = { id: uid(), name: file.name, docType: meta.docType || "Document", visibility: c.meta.filed !== false && u.role === ADVOCATE && meta.visibility === "record" ? "record" : "side", side: v.side, by: u.uid, byName: u.name, at: nowIso() };
      c.documents.push(d); audit(c, u, "Uploaded document: " + d.name); save(); return delay(d);
    },
    openDocument() { return delay({ opened: false, message: "Demo mode stores document details only. On the AWS deployment the file opens from secure storage." }); },
    ackNotice(cnr, nid) {
      const u = me(); const c = caseOr404(cnr); access(c, u);
      need(u.role === ADVOCATE || u.role === LITIGANT, "Only parties and their advocates acknowledge notices.");
      const n = c.notices.find((x) => x.id === nid); if (!n) throw new ApiError(404, "Notice not found.");
      n.acks[u.uid] = nowIso(); audit(c, u, "Acknowledged notice"); save(); return delay({ ok: true });
    },
    registryUpdate(cnr, p) {
      const u = me(); need(u.role === REGISTRY); const c = caseOr404(cnr); access(c, u);
      if (p.scrutiny) {
        const judgeId = String(p.scrutiny.judgeUid || "").trim();
        if (p.scrutiny.status === "Cleared" && judgeId && !c.meta.members.some((m) => m.role === JUDGE) && !(db().users[judgeId] && db().users[judgeId].role === JUDGE)) throw new ApiError(400, "No Judge account with that user ID.");
        const defects = (p.scrutiny.defects || []).map((d) => d.trim()).filter(Boolean);
        c.meta.scrutiny = { status: p.scrutiny.status, defects: p.scrutiny.status === "Defects noted" ? defects : [] };
        if (p.scrutiny.status === "Cleared") {
          const judge = String(p.scrutiny.judgeUid || "").trim();
          if (judge && !c.meta.members.some((m) => m.role === JUDGE)) {
            const j = db().users[judge];
            if (!j || j.role !== JUDGE) throw new ApiError(400, "No Judge account with that user ID.");
            c.meta.members.push({ uid: j.uid, role: JUDGE, side: "C", name: j.name });
          }
          c.meta.stage = Math.max(c.meta.stage, 5);
          c.meta.provisional = false;
          if (String(p.scrutiny.caseNumber || "").trim()) c.meta.title = String(p.scrutiny.caseNumber).trim().slice(0, 80);
          c.events.push({ text: "Registry scrutiny cleared. Case registered and listed.", stage: c.meta.stage, at: nowIso(), by: u.uid });
        } else {
          c.events.push({ text: "Registry scrutiny: defects noted - " + defects.join("; ") + ".", stage: 4, at: nowIso(), by: u.uid });
          addNotice(c, u, "Filing defects noted: " + defects.join("; ") + ". Cure the defects to enable listing.");
        }
      }
      if (p.service) {
        c.meta.service = { status: p.service.status, note: p.service.note || "" };
        c.events.push({ text: ("Service of summons: " + p.service.status + ". " + (p.service.note || "")).trim(), stage: c.meta.stage, at: nowIso(), by: u.uid });
      }
      audit(c, u, "Registry update"); save(); return delay({ ok: true });
    },
    audit(cnr) { const u = me(); need(u.role === JUDGE || u.role === REGISTRY); const c = caseOr404(cnr); access(c, u); return delay(JSON.parse(JSON.stringify(c.audit))); },
    postAnnouncement(p) {
      const u = me(); need(u.role === REGISTRY);
      const a = { id: uid(), title: required(p.title, "Title"), body: required(p.body, "Notice text"), category: required(p.category, "Category"), at: nowIso() };
      db().announcements.unshift(a); save(); return delay(a);
    },
    publicCase(cnr) {
      const c = db().cases[String(cnr || "").trim().toUpperCase()];
      if (!c || c.meta.filed === false) return Promise.reject(new ApiError(404, "No filed case with that CNR number."));
      const m = c.meta;
      return delay({ cnr: m.cnr, title: m.title, caseType: m.caseType, court: m.court, filedOn: m.filedOn, stage: m.stage,
        stageName: STAGE_NAMES[m.stage - 1] || "", nextHearing: m.nextHearing, outcome: m.outcome ? m.outcome.result : null, sample: true });
    },
    addMember(cnr, p) {
      const u = me(); need(u.role === REGISTRY); const c = caseOr404(cnr); access(c, u);
      const t = db().users[String(p.uid || "").trim()];
      if (!t || ![ADVOCATE, LITIGANT, JUDGE].includes(t.role)) throw new ApiError(400, "No advocate, litigant or judge account with that user ID.");
      const side = t.role === JUDGE ? "C" : p.side;
      if (!["P", "R", "C"].includes(side)) throw new ApiError(400, "Side must be P (first party) or R (opposite party).");
      if (c.meta.members.some((m) => m.uid === t.uid)) throw new ApiError(400, "That user is already linked to this case.");
      c.meta.members.push({ uid: t.uid, role: t.role, side, name: t.name });
      if (t.role === ADVOCATE && side === "R" && c.meta.stage >= 5 && c.meta.stage < 7) c.meta.stage = 7;
      const label = side === "C" ? "the Court" : sideLabel(c.meta, side);
      c.events.push({ text: t.name + (t.role === ADVOCATE ? " entered appearance for " : " linked as ") + label + ".", stage: c.meta.stage, at: nowIso(), by: u.uid });
      alertUser(t.uid, "Linked to " + c.meta.title + ": you were linked to this case as " + t.role + ".", "#/case/" + cnr);
      audit(c, u, "Linked " + t.uid + " as " + t.role); save(); return delay({ ok: true });
    },
    frameIssues(cnr, issues) {
      const u = me(); need(u.role === JUDGE); const c = caseOr404(cnr); access(c, u);
      const list = (issues || []).map((i) => String(i).trim()).filter(Boolean);
      if (!list.length) throw new ApiError(400, "Enter at least one issue.");
      c.meta.issues = list; if (c.meta.stage < 9) c.meta.stage = 9;
      c.events.push({ text: "Issues framed (" + list.length + ").", stage: c.meta.stage, at: nowIso(), by: u.uid });
      addNotice(c, u, "The Court has framed " + list.length + " issue(s) for decision.");
      audit(c, u, "Framed issues"); save(); return delay({ ok: true });
    },
    addWitness(cnr, p) {
      const u = me(); need(u.role === ADVOCATE); const c = caseOr404(cnr); const v = access(c, u);
      if (c.meta.filed === false) throw new ApiError(400, "Witnesses are listed after the case is filed.");
      const kind = p.kind || "Witness";
      const w = { id: uid(), side: v.side, name: required(p.name, "Name"), kind, status: "Listed", by: u.uid, at: nowIso() };
      (c.witnesses = c.witnesses || []).push(w);
      c.events.push({ text: kind + " listed for " + sideLabel(c.meta, v.side) + ": " + w.name + ".", stage: c.meta.stage, at: nowIso(), by: u.uid });
      audit(c, u, "Listed witness"); save(); return delay(w);
    },
    witnessStatus(cnr, wid, status) {
      const u = me(); need(u.role === JUDGE); const c = caseOr404(cnr); access(c, u);
      const w = (c.witnesses || []).find((x) => x.id === wid); if (!w) throw new ApiError(404, "Witness not found.");
      w.status = status; w.updatedAt = nowIso();
      let stage = c.meta.stage;
      if (stage >= 10 && stage <= 13) {
        let target = stage;
        if (status === "Examination-in-chief done") target = w.side === "R" ? 13 : 11;
        if (status === "Cross-examination done") target = w.side === "R" ? 13 : 12;
        if (target > stage) { c.meta.stage = target; stage = target; }
      }
      if (status === "Absent") c.meta.lastReason = "Witness absence";
      c.events.push(Object.assign({ text: w.name + ": " + status + ".", stage, at: nowIso(), by: u.uid }, status === "Absent" ? { reason: "Witness absence" } : {}));
      audit(c, u, "Witness status: " + status); save(); return delay({ ok: true, stage });
    },
    recordJudgment(cnr, p) {
      const u = me(); need(u.role === JUDGE); const c = caseOr404(cnr); access(c, u);
      if (c.meta.outcome) throw new ApiError(400, "Judgment has already been recorded.");
      if (!["Allowed", "Dismissed", "Partly allowed"].includes(p.outcome)) throw new ApiError(400, "Choose the outcome.");
      const text = required(p.text, "Judgment text"); const at = nowIso();
      c.orders.push({ id: "J" + uid(), title: "Judgment: " + p.outcome, text, kind: "judgment", at, by: u.uid, explanation: "" });
      if (p.decree) c.orders.push({ id: "D" + uid(), title: "Decree", text: required(p.decreeText, "Decree text"), kind: "decree", at, by: u.uid, explanation: "" });
      Object.assign(c.meta, { outcome: { result: p.outcome, decree: !!p.decree, at: at.slice(0, 10) }, stage: p.decree ? 16 : 15, nextHearing: null });
      c.events.push({ text: "Judgment delivered: " + p.outcome + "." + (p.decree ? " Decree drawn." : ""), stage: c.meta.stage, at, by: u.uid });
      addNotice(c, u, "Judgment delivered on " + at.slice(0, 10) + ": " + p.outcome + "." + (p.decree ? " A decree has been drawn." : ""));
      audit(c, u, "Recorded judgment"); save(); return delay({ ok: true });
    },
    recordAppeal(cnr, p) {
      const u = me(); need(u.role === ADVOCATE); const c = caseOr404(cnr); const v = access(c, u);
      if (!c.meta.outcome) throw new ApiError(400, "An appeal can be recorded only after judgment.");
      if (c.meta.appeal) throw new ApiError(400, "An appeal is already recorded.");
      const a = { court: required(p.court, "Appellate court"), reference: String(p.reference || "").trim(), filedOn: required(p.filedOn, "Date of filing"), side: v.side };
      Object.assign(c.meta, { appeal: a, stage: 18 });
      c.events.push({ text: "Appeal filed by " + sideLabel(c.meta, v.side) + " before " + a.court + ".", stage: 18, at: nowIso(), by: u.uid });
      addNotice(c, u, "An appeal has been filed before " + a.court + " on " + a.filedOn + ".");
      audit(c, u, "Recorded appeal"); save(); return delay({ ok: true });
    },
    requestLegalAid(cnr, reason) {
      const u = me(); need(u.role === LITIGANT); const c = caseOr404(cnr); const v = access(c, u);
      const r = { id: uid(), cnr, title: c.meta.title, uid: u.uid, name: u.name, side: v.side, reason: required(reason, "Reason"), status: "Pending", at: nowIso() };
      (c.legalAid = c.legalAid || []).push(r); db().legalAid.unshift(r);
      audit(c, u, "Requested legal aid"); save(); return delay(r);
    },
    listLegalAid() { const u = me(); need(u.role === REGISTRY); return delay(JSON.parse(JSON.stringify(db().legalAid))); },
    decideLegalAid(rid, p) {
      const u = me(); need(u.role === REGISTRY);
      const r = db().legalAid.find((x) => x.id === rid); if (!r) throw new ApiError(404, "Request not found.");
      if (!["Assigned", "Not eligible"].includes(p.status)) throw new ApiError(400, "Choose Assigned or Not eligible.");
      const c = caseOr404(r.cnr);
      const patch = { status: p.status, note: String(p.note || "").trim(), decidedAt: nowIso() };
      if (p.status === "Assigned") {
        const a = db().users[String(p.advocateUid || "").trim()];
        if (!a || a.role !== ADVOCATE) throw new ApiError(400, "No advocate account with that user ID.");
        if (!c.meta.members.some((m) => m.uid === a.uid)) {
          c.meta.members.push({ uid: a.uid, role: ADVOCATE, side: r.side, name: a.name });
          c.events.push({ text: "Legal-aid advocate " + a.name + " assigned to " + sideLabel(c.meta, r.side) + ".", stage: c.meta.stage, at: nowIso(), by: u.uid });
        }
        Object.assign(patch, { advocateUid: a.uid, advocateName: a.name });
        alertUser(a.uid, "Legal-aid assignment: you have been assigned in " + r.title + ".", "#/case/" + r.cnr);
      }
      alertUser(r.uid, "Legal-aid request: your request in " + r.title + " is: " + p.status + ".", "#/case/" + r.cnr);
      Object.assign(r, patch);
      const local = (c.legalAid || []).find((x) => x.id === rid); if (local) Object.assign(local, patch);
      save(); return delay({ ok: true });
    },
    listUsers(role) { const u = me(); need(u.role === REGISTRY); return delay(Object.values(db().users).filter((x) => !role || x.role === role)); },
    createUser(p) {
      const u = me(); need(u.role === REGISTRY);
      const id = String(p.uid || "").trim().toLowerCase();
      if (!/^[a-z][a-z0-9_]{2,31}$/.test(id)) throw new ApiError(400, "User ID: 3 to 32 lower-case letters, digits or _, starting with a letter.");
      if (![JUDGE, ADVOCATE, LITIGANT, REGISTRY].includes(p.role)) throw new ApiError(400, "Choose a role.");
      if (db().users[id]) throw new ApiError(400, "That user ID is already taken.");
      db().users[id] = { uid: id, name: required(p.name, "Name"), role: p.role };
      save();
      return delay({ uid: id, role: p.role, temporaryPassword: null, note: "Demo mode: the account is created without a password; sign in from the sample-account list. On AWS, Amazon Cognito issues a temporary password that must be changed at first sign-in." });
    },
    alerts() {
      const u = me(); const list = db().alerts[u.uid] || []; const seen = db().alertSeen[u.uid] || "";
      const out = list.map((a) => Object.assign({ unread: a.at > seen }, a));
      return delay({ alerts: out, unread: out.filter((a) => a.unread).length });
    },
    readAlerts() { const u = me(); db().alertSeen[u.uid] = nowIso(); save(); return delay({ ok: true }); },
    translate() { return Promise.reject(new ApiError(501, "Translation uses Amazon Translate and is available on the AWS deployment.")); },
    ask() { return Promise.reject(new ApiError(501, "The case assistant uses Amazon Bedrock and is available on the AWS deployment.")); },
    resetDemo() { demo = buildDemo(); save(); },
  };

  window.NS_API = Object.assign({ AWS_MODE, Session, ApiError, logout() { Session.clear(); } }, AWS_MODE ? AwsApi : DemoApi);
})();
