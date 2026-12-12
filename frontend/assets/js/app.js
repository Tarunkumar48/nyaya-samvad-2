/* Nyaya Samvad - single-page application (no build step). */
(function () {
  "use strict";
  const API = window.NS_API, C = window.NS_CONTENT, icon = C.icon;
  const main = document.getElementById("main");
  const state = { route: "", cnr: null, tab: null, caseData: null };
  const ROLE_LABEL = { Judge: "Judge", Advocate: "Advocate", Litigant: "Litigant", Registry: "Court Registry" };

  /* ------------------------------------------------------------ helpers */
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  /* escape, then show ISO dates inside text in formal form (13 Dec 2026) */
  function txt(s) { return esc(s).replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (m) => fmt(m)); }
  function toDate(iso) { return iso ? new Date(iso.length === 10 ? iso + "T12:00:00" : iso) : null; }
  function fmt(iso) { const d = toDate(iso); return d ? d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "Not fixed"; }
  function fmtTime(iso) { const d = toDate(iso); return d ? d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : ""; }
  function today() { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function daysUntil(iso) { if (!iso) return null; return Math.round((toDate(iso) - toDate(today())) / 864e5); }
  function inDays(iso) { const n = daysUntil(iso); if (n === null) return ""; if (n === 0) return "Today"; if (n === 1) return "Tomorrow"; if (n < 0) return Math.abs(n) + " days ago"; return "In " + n + " days"; }
  function stageName(n) { const s = C.STAGES[n - 1]; return s ? s.title : "Stage " + n; }
  function partiesText(meta) { return (meta.parties || []).map((p) => esc(p.name) + " <span class='s'>(" + esc(p.label) + ")</span>").join(" <i>v.</i> "); }
  function partiesPlain(meta) { return (meta.parties || []).map((p) => p.name).join(" v. "); }
  function initials(name) { return String(name || "?").replace(/^(Adv\.|Registry Officer,?)\s*/i, "").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase(); }
  function session() { return API.Session.get(); }
  function badge(text, kind) { return '<span class="badge ' + (kind || "") + '">' + esc(text) + "</span>"; }
  function flagBadges(flags) { return (flags || []).map((f) => badge(f, f.startsWith("Filing") || f.startsWith("Non-service") ? "bad" : "warn")).join(" "); }
  function progress(stage) {
    return '<div class="progress" aria-hidden="true"><span style="width:' + Math.round((stage / 18) * 100) + '%"></span></div>' +
      '<div class="progress-lbl"><span>Stage ' + stage + " of 18 &middot; " + esc(stageName(stage)) + "</span></div>";
  }
  function toast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg; t.classList.add("show");
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), 3200);
  }
  function fail(err) {
    if (err && err.status === 401) { renderHeader(); openLogin(err.message); return; }
    toast((err && err.message) || "Something went wrong.");
  }
  function sideOf(meta, uid) { const m = (meta.members || []).find((x) => x.uid === uid); return m ? m.side : null; }
  function counterpart(role) { return role === "Advocate" ? "client" : "advocate"; }

  /* ------------------------------------------------------------ header & footer */
  function renderHeader() {
    const s = session();
    const acc = document.getElementById("account");
    if (s && s.uid) {
      acc.innerHTML =
        '<a class="btn btn-ghost btn-sm" href="#/dashboard">My dashboard</a>' +
        '<div class="alerts-wrap"><button class="btn btn-ghost btn-sm bell" data-action="alerts" aria-label="Alerts" aria-haspopup="true">' + icon("bell") + '<span class="bell-n" id="bell-n" hidden></span></button><div class="alerts-pop" id="alerts-pop" hidden></div></div>' +
        '<div class="user-chip"><span class="avatar">' + esc(initials(s.name)) + '</span><span class="who">' + esc(s.name) + "<small>" + esc(ROLE_LABEL[s.role] || s.role) + "</small></span>" +
        '<button class="btn btn-ghost btn-sm" data-action="logout" title="Sign out">' + icon("logout") + '<span class="sr-only">Sign out</span></button></div>';
    } else {
      acc.innerHTML = '<button class="btn btn-primary" data-action="open-login">' + icon("lock") + "Login</button>";
    }
    document.querySelectorAll(".nav a").forEach((a) => a.classList.toggle("active", a.getAttribute("href") === "#/" + state.route.split("/")[0] || (a.getAttribute("href") === "#/" && state.route === "")));
    if (s && s.uid) setTimeout(pollAlerts, 0);
    document.getElementById("topbar-mode").textContent = API.AWS_MODE ? "Prototype deployment" : "Prototype · demo mode with sample data";
  }

  /* ------------------------------------------------------------ public pages */
  function annCard(a) {
    const d = toDate(a.at);
    return '<article class="ann-card"><div class="ann-date"><b>' + d.getDate() + "</b><span>" + d.toLocaleString("en-IN", { month: "short" }) + '</span></div><div class="ann-body"><div class="meta">' +
      badge(a.category, "dark") + (a.sample ? badge("Sample", "sample") : "") + "</div><h3>" + esc(a.title) + "</h3><p>" + txt(a.body) + "</p></div></article>";
  }

  async function viewHome() {
    const roles = [
      ["gavel", "Judge", "Case intelligence and official proceedings", ["Consolidated case brief and procedural history", "Record proceedings, fix the next date and pass orders", "Pending matters: service, defects, adjournments"]],
      ["briefcase", "Advocate", "Client and case management", ["All cases and hearing dates in one schedule", "Request documents from clients with due dates", "Confidential channel with each client"]],
      ["user", "Litigant", "Case understanding and updates", ["Present stage of the case in plain terms", "Next date, notices and documents to provide", "Orders with a plain-language explanation"]],
      ["building", "Court Registry", "Court administration", ["Scrutiny of filings and defects", "Tracking of service of summons", "Official announcements to the public"]],
    ];
    main.innerHTML =
      '<section class="hero"><div class="container"><div class="hero-text">' +
      '<p class="eyebrow">Unified Case Communication Platform</p><h1>Nyaya Samvad</h1><p class="hi-title">न्याय संवाद</p>' +
      '<p class="lead">One official and secure channel for the Bench, the Bar, litigants and the Court Registry, with factual tracking of every stage of a case.</p>' +
      '<div class="hero-actions"><button class="btn btn-primary" data-action="open-login">' + icon("lock") + 'Sign in</button><a class="btn btn-light" href="#/stages">View the stages of a case</a></div>' +
      '<ul class="hero-points"><li>' + icon("shield") + "Role-based access</li><li>" + icon("bell") + "Acknowledged official notices</li><li>" + icon("lock") + "Confidential advocate&ndash;client channel</li></ul>" +
      '</div><div class="seal-stage" aria-hidden="true"><div class="glow"></div><div class="ring r1"></div><div class="ring r2"></div><div class="ring r3"></div>' + C.seal("seal", true) + '<div class="sheen"></div></div></div></section>' +

      '<section class="section"><div class="container"><div class="section-head"><div class="section-title"><small>One platform</small><h2>Who it serves</h2></div>' +
      "<p>Every stakeholder works from the same verified case record. Each sees only the information relevant to their role, through a single sign-in.</p></div>" +
      '<div class="grid-4">' + roles.map((r) => '<div class="card role-card"><div class="icon">' + icon(r[0]) + "</div><h3>" + r[1] + '</h3><p class="s" style="color:var(--muted);font-size:.88rem">' + r[2] + "</p><ul>" + r[3].map((x) => "<li>" + x + "</li>").join("") + "</ul></div>").join("") + "</div></div></section>" +

      '<section class="section alt"><div class="container"><div class="section-head"><div class="section-title"><small>Process tracking</small><h2>How a case moves</h2></div>' +
      "<p>Every case on the platform is tracked against these eighteen stages. Parties always know the present stage and the next step.</p></div>" +
      '<div class="rail">' + C.STAGES.map((s) => '<a href="#/stages/' + s.n + '"><span class="n">' + s.n + "</span><span>" + esc(s.title) + "</span></a>").join("") + "</div></div></section>" +

      '<section class="section"><div class="container"><div class="section-head"><div class="section-title"><small>Safeguards</small><h2>Three channels, kept separate</h2></div>' +
      "<p>The Court never receives off-record messages from a party through this platform. Confidential advice stays between an advocate and the client.</p></div>" +
      '<div class="grid-3">' +
      '<div class="card channel"><span class="tag">Channel 1</span><h3>Official court record</h3><p>Orders, notices, proceedings and filed documents, issued only through the Court and the Registry. Every notice keeps a record of acknowledgement by each party.</p></div>' +
      '<div class="card channel c2"><span class="tag">Channel 2</span><h3>Confidential advocate&ndash;client</h3><p>Messages, document requests and private documents between an advocate and the client on the same side. Not visible to the Court, the Registry or the opposite party.</p></div>' +
      '<div class="card channel c3"><span class="tag">Channel 3</span><h3>Public announcements</h3><p>Court holidays, Lok Adalat sittings, legal aid and filing guidelines. Published only by the Registry and open to all without sign-in.</p></div>' +
      "</div></div></section>" +

      '<section class="section alt"><div class="container"><div class="section-head"><div class="section-title"><small>From the Registry</small><h2>Announcements</h2></div>' +
      '<p>Official notices for litigants, advocates and the public. <a href="#/announcements">View all announcements</a></p></div><div class="grid-2" id="home-ann"><p class="loading">Loading announcements&hellip;</p></div></div></section>' +

      '<section class="section"><div class="container"><div class="section-head"><div class="section-title"><small>Official figures</small><h2>Why this platform is needed</h2></div>' +
      "<p>Case information already exists across many government systems. What is missing is one role-aware, two-way channel that connects the people in each case.</p></div>" +
      '<div class="grid-4">' + C.STATS.map((s) => '<div class="card stat"><div class="num">' + esc(s.num) + '</div><div class="lbl">' + esc(s.label) + '</div><div class="src">Source: <a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.src) + "</a></div></div>").join("") + "</div>" +
      '<div class="banner info" style="margin-top:20px">' + icon("file") + '<div>The eCommittee of the Supreme Court of India states that &ldquo;tier-based access to data must be specified, based on the role of a person&rdquo;. <a href="' + esc(C.SOURCES[2].url) + '" target="_blank" rel="noopener">Digital Courts Vision &amp; Roadmap, Phase III</a></div></div>' +
      "</div></section>";
    try {
      const anns = await API.announcements();
      const box = document.getElementById("home-ann");
      if (box) box.innerHTML = anns.slice(0, 4).map(annCard).join("") || '<p class="empty">No announcements.</p>';
    } catch (e) { fail(e); }
  }

  function pageHead(title, sub, crumbs) {
    return '<section class="page-head"><div class="container"><div class="crumbs">' + (crumbs || '<a href="#/">Home</a>') + "</div><h1>" + title + "</h1>" + (sub ? "<p>" + sub + "</p>" : "") + "</div></section>";
  }

  function viewStages(n) {
    main.innerHTML = pageHead("Stages of a case", "The step-by-step procedure followed in court, used for factual tracking of every case on the platform.", '<a href="#/">Home</a> / Stages') +
      '<div class="container dash"><div class="dash-grid"><div style="display:flex;flex-direction:column;gap:14px">' +
      C.STAGES.map((s) => '<article class="stage-card' + (String(s.n) === n ? " hl" : "") + '" id="stage-' + s.n + '"><div class="n">' + s.n + "</div><div><h3>" + esc(s.title) + "</h3><p style=\"margin:0\">" + esc(s.summary) + "</p>" +
        (s.points.length ? "<ul>" + s.points.map((p) => "<li>" + esc(p) + "</li>").join("") + "</ul>" : "") + "</div></article>").join("") +
      '</div><aside><div class="panel"><div class="panel-h"><h3>Common reasons for delay</h3></div><div class="panel-b"><ul class="list-plain">' + C.DELAY_REASONS.map((r) => "<li>" + esc(r) + "</li>").join("") +
      '</ul><p class="s" style="font-size:.84rem;color:var(--muted);margin-top:10px">The platform flags these in each case so that the Court, the Registry and the advocates can act before a hearing is lost.</p></div></div>' +
      '<div class="panel"><div class="panel-h"><h3>Documents usually required</h3></div><div class="panel-b"><ul class="list-plain">' + C.DOCUMENTS_REQUIRED.map((r) => "<li>" + esc(r) + "</li>").join("") + "</ul></div></div></aside></div></div>";
    if (n) { const el = document.getElementById("stage-" + n); if (el) el.scrollIntoView({ block: "start" }); }
  }

  async function viewAnnouncements() {
    main.innerHTML = pageHead("Announcements", "Official notices published by the Court Registry.", '<a href="#/">Home</a> / Announcements') +
      '<div class="container dash"><div class="field" style="max-width:280px"><label for="ann-filter">Category</label><select id="ann-filter"><option value="">All categories</option>' +
      C.ANN_CATEGORIES.map((c) => "<option>" + esc(c) + "</option>").join("") + '</select></div><div class="grid-2" id="ann-list"><p class="loading">Loading&hellip;</p></div></div>';
    try {
      const anns = await API.announcements();
      const draw = () => {
        const f = document.getElementById("ann-filter").value;
        const list = anns.filter((a) => !f || a.category === f);
        document.getElementById("ann-list").innerHTML = list.map(annCard).join("") || '<p class="empty">No announcements in this category.</p>';
      };
      document.getElementById("ann-filter").addEventListener("change", draw);
      draw();
    } catch (e) { fail(e); }
  }

  function viewAbout() {
    main.innerHTML = pageHead("About the platform", "Objective, safeguards and sources.", '<a href="#/">Home</a> / About') +
      '<div class="container dash"><div class="dash-grid"><div>' +
      '<div class="panel"><div class="panel-h"><h3>Objective</h3></div><div class="panel-b"><p>To create a common, secure and intelligent communication platform connecting judges, lawyers, clients and court administration, where every stakeholder can access the information relevant to their role, understand the progress of a case, communicate through an official channel and manage the next steps without unnecessary confusion.</p></div></div>' +
      '<div class="panel"><div class="panel-h"><h3>How it works</h3></div><div class="panel-b"><ol class="list-plain">' +
      "<li>Each case has one verified record, identified by its CNR number.</li>" +
      "<li>A single sign-in serves all stakeholders. The role is set on the account by the Registry, not chosen by the user.</li>" +
      "<li>The Court records proceedings and passes orders. Every party is notified and each acknowledgement is recorded.</li>" +
      "<li>Advocates request documents from their clients and communicate on a confidential channel that the Court cannot see.</li>" +
      "<li>The Registry handles scrutiny, service of summons and public announcements, and monitors the common reasons for delay.</li>" +
      "<li>Plain-language explanations of orders are shown separately from the order and never replace it.</li></ol></div></div>" +
      '<div class="panel"><div class="panel-h"><h3>Data protection</h3></div><div class="panel-b"><p>The platform is designed around the Digital Personal Data Protection Act, 2023 and the DPDP Rules, 2025: role-based and case-based access, minimal personal data, encryption at rest and in transit, and an audit record of every view and action. All data is hosted in India.</p></div></div>' +
      '</div><aside><div class="panel"><div class="panel-h"><h3>Official sources</h3></div><div class="panel-b"><ul class="list-plain">' + C.SOURCES.map((s) => '<li><a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.title) + "</a></li>").join("") + "</ul></div></div>" +
      '<div class="banner warn">' + icon("flag") + "<div>This is a prototype for demonstration. It is not an official website of the Government of India or of any court. All cases, names and orders shown are fictional sample data.</div></div>" +
      (API.AWS_MODE ? "" : '<button class="btn btn-ghost btn-sm" data-action="reset-demo">Reset sample data</button>') + "</aside></div></div>";
  }

  /* ------------------------------------------------------------ login */
  function openLogin(message) {
    const demo = !API.AWS_MODE;
    const tiles = demo ? [["judge1", "Judge"], ["adv_menon", "Advocate"], ["asha", "Litigant"], ["registry1", "Court Registry"]] : [];
    const more = demo ? API.demoUsers().filter((u) => !tiles.some((t) => t[0] === u.uid)) : [];
    const root = document.getElementById("modal-root");
    root.innerHTML =
      '<div class="modal-backdrop" data-action="backdrop"><div class="login" role="dialog" aria-modal="true" aria-labelledby="login-title">' +
      '<div class="login-side"><div>' + C.seal("seal", true) + "<h2>Nyaya Samvad</h2><p>A single, secure sign-in for every stakeholder in a case.</p>" +
      "<ul><li>" + icon("gavel") + "Judges</li><li>" + icon("briefcase") + "Advocates</li><li>" + icon("user") + "Litigants</li><li>" + icon("building") + "Court Registry</li></ul></div>" +
      '<p style="font-size:.78rem;margin:0;opacity:.8">Your role is set on your account by the Registry.</p></div>' +
      '<div class="login-main"><button class="close" data-action="close-modal" aria-label="Close">&times;</button>' +
      '<h3 id="login-title">Sign in</h3><p class="role-note">Common sign-in for Judges, Advocates, Litigants and Registry staff.</p>' +
      (message ? '<div class="err" role="alert">' + esc(message) + "</div>" : "") +
      '<form data-form="login" autocomplete="on"><div class="field"><label for="login-user">User ID</label><input id="login-user" name="username" type="text" autocomplete="username" required></div>' +
      '<div class="field"><label for="login-pass">Password</label><input id="login-pass" name="password" type="password" autocomplete="current-password" ' + (demo ? "" : "required") + ">" +
      (demo ? '<span class="hint">Demo mode: no password is needed for sample accounts.</span>' : "") + "</div>" +
      '<button class="btn btn-primary" style="width:100%" type="submit">' + icon("lock") + "Sign in</button></form>" +
      (demo ? '<div class="demo-box"><h4>Sample accounts (demo only)</h4><div class="demo-grid">' +
        tiles.map((t) => '<button type="button" data-action="demo-login" data-uid="' + t[0] + '"><b>' + t[1] + "</b><span>" + esc((API.demoUsers().find((u) => u.uid === t[0]) || {}).name) + "</span></button>").join("") +
        '</div><p class="hint" style="font-size:.78rem;color:var(--muted);margin:10px 0 0">Other sample accounts: ' + more.map((u) => '<a href="#" data-action="demo-login" data-uid="' + u.uid + '">' + esc(u.name) + "</a>").join(", ") + "</p></div>" : "") +
      "</div></div></div>";
    setTimeout(() => { const f = document.getElementById("login-user"); if (f) f.focus(); }, 30);
  }
  function closeModal() { document.getElementById("modal-root").innerHTML = ""; }
  async function doLogin(username, password) {
    try {
      const r = await API.login(username, password);
      if (r && r.challenge) { openNewPassword(r); return; }
      closeModal(); renderHeader(); pollAlerts();
      if (location.hash === "#/dashboard") route(); else location.hash = "#/dashboard";
    } catch (e) { openLogin(e.message); const f = document.getElementById("login-user"); if (f) f.value = username || ""; }
  }

  /* ------------------------------------------------------------ dashboards */
  function caseCard(c, s) {
    const chips = [];
    if (c.filed === false) chips.push(badge("In preparation · not yet filed", "warn"));
    if (c.pendingRequests) chips.push(badge(c.pendingRequests + " document" + (c.pendingRequests > 1 ? "s" : "") + " requested", "warn"));
    if (c.unackedNotices) chips.push(badge(c.unackedNotices + " notice" + (c.unackedNotices > 1 ? "s" : "") + " to acknowledge", "warn"));
    if (s.role !== "Litigant") chips.push(flagBadges(c.flags));
    return '<a class="case-card" href="#/case/' + esc(c.cnr) + '"><div class="top"><div><h3>' + esc(c.title) + '</h3><div class="parties">' + partiesText(c) + "</div></div>" +
      (c.sample ? badge("Sample", "sample") : "") + '</div><div class="meta"><span>CNR ' + esc(c.cnr) + "</span><span>" + esc(c.court) + "</span><span>Next date: <b>" + fmt(c.nextHearing) + "</b>" + (c.nextHearing ? " (" + inDays(c.nextHearing) + ")" : "") + "</span></div>" +
      (chips.length ? '<div class="meta">' + chips.join(" ") + "</div>" : "") + progress(c.stage) + "</a>";
  }
  function kpis(list) { return '<div class="kpis">' + list.map((k) => '<div class="kpi"><div class="k">' + k[0] + '</div><div class="v">' + k[1] + '</div><div class="d">' + (k[2] || "&nbsp;") + "</div></div>").join("") + "</div>"; }
  function panel(title, body, extra, tight) { return '<div class="panel"><div class="panel-h"><h3>' + title + "</h3>" + (extra || "") + '</div><div class="panel-b' + (tight ? " tight" : "") + '">' + body + "</div></div>"; }
  function annCompact(anns) {
    return anns.slice(0, 3).map((a) => '<div style="padding:8px 0;border-bottom:1px solid #f0e8da"><div style="display:flex;gap:6px;align-items:center;margin-bottom:3px">' + badge(a.category, "dark") + '<span class="s" style="font-size:.78rem;color:var(--muted)">' + fmt(a.at) + "</span></div><b style=\"font-size:.9rem\">" + esc(a.title) + "</b></div>").join("") + '<p style="margin:10px 0 0"><a href="#/announcements">All announcements</a></p>';
  }

  async function viewDashboard() {
    const s = session();
    if (!s || !s.uid) { location.hash = "#/"; openLogin("Please sign in to view your dashboard."); return; }
    main.innerHTML = pageHead("Welcome, " + esc(s.name), esc(ROLE_LABEL[s.role]) + " &middot; " + new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" }), '<a href="#/">Home</a> / Dashboard') + '<div class="container dash"><p class="loading">Loading&hellip;</p></div>';
    let cases, anns;
    try { [cases, anns] = await Promise.all([API.listCases(), API.announcements()]); } catch (e) { fail(e); return; }
    const box = main.querySelector(".dash");
    state.cases = cases;
    const soon = (c) => c.nextHearing && daysUntil(c.nextHearing) >= 0 && daysUntil(c.nextHearing) <= 7;
    const next = cases.filter((c) => c.nextHearing && daysUntil(c.nextHearing) >= 0)[0];
    const sum = (k) => cases.reduce((t, c) => t + (c[k] || 0), 0);

    if (s.role === "Litigant") {
      const todo = [];
      cases.forEach((c) => {
        if (c.filed === false) todo.push(["", "Your advocate is preparing this case for filing. No action is needed from you unless requested.", c, "prepare"]);
        if (c.pendingRequests) todo.push(["warn", "Provide " + c.pendingRequests + " document" + (c.pendingRequests > 1 ? "s" : "") + " requested by your advocate", c, "documents"]);
        if (c.unackedNotices) todo.push(["warn", "Acknowledge " + c.unackedNotices + " official notice" + (c.unackedNotices > 1 ? "s" : ""), c, "orders"]);
        if (soon(c)) todo.push(["", "Hearing " + inDays(c.nextHearing).toLowerCase() + " (" + fmt(c.nextHearing) + ")", c, "status"]);
      });
      box.innerHTML = kpis([["My cases", cases.length], ["Next date of hearing", next ? fmt(next.nextHearing) : "Not fixed", next ? esc(next.title) : ""], ["Documents requested", sum("pendingRequests"), "by your advocate"], ["Notices to acknowledge", sum("unackedNotices"), "official notices"]]) +
        '<div class="dash-grid"><div>' + panel("My cases", cases.map((c) => caseCard(c, s)).join("") || '<p class="empty">No cases are linked to your account.</p>') + "</div><aside>" +
        panel("What you need to do", todo.length ? '<ul class="suggest">' + todo.map((t) => '<li><span class="dot ' + t[0] + '"></span><span>' + txt(t[1]) + '<br><a href="#/case/' + esc(t[2].cnr) + "/" + t[3] + '">' + esc(t[2].title) + "</a></span></li>").join("") + "</ul>" : '<p class="empty">Nothing pending. You are up to date.</p>') +
        panel("Announcements", annCompact(anns)) +
        panel("Documents usually required", '<ul class="list-plain">' + C.DOCUMENTS_REQUIRED.map((d) => "<li>" + esc(d) + "</li>").join("") + "</ul>") + "</aside></div>";
      if (cases.some((c) => c.nextHearing && daysUntil(c.nextHearing) >= 0)) box.insertAdjacentHTML("afterbegin", '<div style="display:flex;justify-content:flex-end;margin:-6px 0 16px"><button class="btn btn-ghost btn-sm" data-action="ics-all">' + icon("calendar") + "Add my hearing dates to calendar</button></div>");
    } else if (s.role === "Advocate") {
      const tips = [];
      cases.forEach((c) => {
        if (soon(c) && c.pendingRequests) tips.push(["bad", "Hearing " + inDays(c.nextHearing).toLowerCase() + " in " + c.title + ": " + c.pendingRequests + " requested document(s) still pending from the client.", c, "documents"]);
        else if (c.pendingRequests) tips.push(["warn", c.pendingRequests + " requested document(s) pending from the client in " + c.title + ".", c, "documents"]);
        if (c.submittedRequests) tips.push(["", c.submittedRequests + " document(s) submitted by the client await your verification in " + c.title + ".", c, "documents"]);
        if ((c.flags || []).includes("Non-service of summons")) tips.push(["warn", "Summons not yet served in " + c.title + ". Consider steps for fresh service.", c, "status"]);
        if ((c.flags || []).includes("Filing defects pending")) tips.push(["bad", "Cure the filing defects in " + c.title + " to enable listing.", c, "orders"]);
        if (c.unackedNotices) tips.push(["", "You have " + c.unackedNotices + " official notice(s) to acknowledge in " + c.title + ".", c, "orders"]);
      });
      const clients = {};
      cases.forEach((c) => (c.members || []).filter((m) => m.role === "Litigant" && m.side === c.mySide).forEach((m) => {
        clients[m.uid] = clients[m.uid] || { name: m.name, cases: [], pending: 0 };
        clients[m.uid].cases.push(c); clients[m.uid].pending += c.pendingRequests || 0;
      }));
      const schedule = cases.filter((c) => c.nextHearing);
      cases.filter((c) => c.filed === false).forEach((c) => tips.unshift(["warn", "Case for " + c.parties[0].name + " is in preparation. Complete the checklist and file it before the court.", c, "prepare"]));
      box.innerHTML = '<div style="display:flex;justify-content:flex-end;margin:-6px 0 16px"><a class="btn btn-primary" href="#/new-case">' + icon("briefcase") + "Open a new case</a></div>" + kpis([["Active cases", cases.length], ["Hearings in next 7 days", cases.filter(soon).length], ["Documents pending from clients", sum("pendingRequests")], ["Awaiting your verification", sum("submittedRequests")]]) +
        '<div class="dash-grid"><div>' +
        panel("Hearing schedule", '<table class="tbl"><thead><tr><th>Date</th><th>Case</th><th>Stage</th><th></th></tr></thead><tbody>' + (schedule.map((c) => "<tr><td><span class='t'>" + fmt(c.nextHearing) + "</span><div class='s'>" + inDays(c.nextHearing) + "</div></td><td><span class='t'>" + esc(c.title) + "</span><div class='s'>" + esc(partiesPlain(c)) + "</div></td><td>" + c.stage + ". " + esc(stageName(c.stage)) + "</td><td><a class='btn btn-ghost btn-sm' href='#/case/" + esc(c.cnr) + "'>Open</a></td></tr>").join("") || "<tr><td colspan='4' class='empty'>No hearings fixed.</td></tr>") + "</tbody></table>", "", true) +
        panel("Clients", '<table class="tbl"><thead><tr><th>Client</th><th>Cases</th><th>Documents pending</th></tr></thead><tbody>' + Object.values(clients).map((cl) => "<tr><td class='t'>" + esc(cl.name) + "</td><td>" + cl.cases.map((c) => "<a href='#/case/" + esc(c.cnr) + "'>" + esc(c.title) + "</a>").join("<br>") + "</td><td>" + (cl.pending ? badge(cl.pending + " pending", "warn") : badge("None", "ok")) + "</td></tr>").join("") + "</tbody></table>", "", true) +
        panel("All cases", cases.map((c) => caseCard(c, s)).join("")) +
        "</div><aside>" + panel("Suggestions", tips.length ? '<ul class="suggest">' + tips.map((t) => '<li><span class="dot ' + t[0] + '"></span><span>' + txt(t[1]) + ' <a href="#/case/' + esc(t[2].cnr) + "/" + t[3] + '">Open</a></span></li>').join("") + "</ul>" : '<p class="empty">No pending suggestions.</p>', badge("Based on case records")) +
        panel("Announcements", annCompact(anns)) + "</aside></div>";
      const clashes = hearingClashes(cases);
      box.insertAdjacentHTML("afterbegin", clashes.map((e) => '<div class="banner warn">' + icon("calendar") + "<div><b>Hearing clash on " + fmt(e[0]) + ":</b> " + e[1].map((c) => esc(c.title) + " (" + esc(c.court) + ")").join(" and ") + ". Arrange appearance or seek accommodation in advance.</div></div>").join(""));
      box.querySelector("a[href='#/new-case']").insertAdjacentHTML("beforebegin", '<button class="btn btn-ghost" data-action="ics-all" style="margin-right:8px">' + icon("calendar") + "Export hearings (.ics)</button>");
    } else if (s.role === "Judge") {
      const flagged = cases.filter((c) => (c.flags || []).length);
      box.innerHTML = kpis([["Assigned cases", cases.length], ["Listed in next 7 days", cases.filter(soon).length], ["Matters with delay flags", flagged.length], ["Awaiting service of summons", cases.filter((c) => (c.flags || []).includes("Non-service of summons")).length]]) +
        '<div class="dash-grid"><div>' +
        '<div id="cause-slot">' + causeListPanel(cases) + "</div>" +
        panel("All assigned cases", '<table class="tbl"><thead><tr><th>Date</th><th>Case</th><th>Stage</th><th>Flags</th><th></th></tr></thead><tbody>' + cases.map((c) => "<tr><td><span class='t'>" + fmt(c.nextHearing) + "</span><div class='s'>" + (c.outcome ? "Judgment delivered" : inDays(c.nextHearing)) + "</div></td><td><span class='t'>" + esc(c.title) + "</span><div class='s'>" + esc(partiesPlain(c)) + "</div></td><td>" + c.stage + ". " + esc(stageName(c.stage)) + "</td><td>" + (flagBadges(c.flags) || badge("None", "ok")) + "</td><td><a class='btn btn-dark btn-sm' href='#/case/" + esc(c.cnr) + "'>Open brief</a></td></tr>").join("") + "</tbody></table>", "", true) +
        "</div><aside>" + panel("Delay monitor", flagged.length ? '<ul class="suggest">' + flagged.map((c) => '<li><span class="dot warn"></span><span><a href="#/case/' + esc(c.cnr) + '">' + esc(c.title) + "</a><br>" + flagBadges(c.flags) + "</span></li>").join("") + "</ul>" : '<p class="empty">No delay flags.</p>') +
        panel("Confidentiality", '<div class="banner lock" style="margin:0">' + icon("lock") + "<div>Advocate&ndash;client communication and private documents are not available to the Court. Only the official record is shown.</div></div>") + "</aside></div>";
    } else {
      const queue = cases.filter((c) => c.stage <= 4 || (c.scrutiny && c.scrutiny.status === "Defects noted"));
      const flagged = cases.filter((c) => (c.flags || []).length);
      box.innerHTML = kpis([["Cases in court", cases.length], ["Filings with defects", cases.filter((c) => c.scrutiny && c.scrutiny.status === "Defects noted").length], ["Summons not served", cases.filter((c) => (c.flags || []).includes("Non-service of summons")).length], ["Acknowledgements pending", sum("partiesUnacked"), "across all notices"]]) +
        '<div class="dash-grid"><div>' +
        analyticsPanel(cases) + '<div id="cause-slot">' + causeListPanel(cases) + "</div>" +
        panel("Legal-aid requests", '<div id="la-box"><p class="loading">Loading&hellip;</p></div>', badge("Legal Services Authorities Act, 1987")) +
        panel("Scrutiny queue", '<table class="tbl"><thead><tr><th>Filing</th><th>Status</th><th>Defects</th><th></th></tr></thead><tbody>' + (queue.map((c) => "<tr><td><span class='t'>" + esc(c.title) + "</span><div class='s'>" + esc(partiesPlain(c)) + "</div></td><td>" + badge(c.scrutiny.status, c.scrutiny.status === "Cleared" ? "ok" : "bad") + "</td><td>" + esc((c.scrutiny.defects || []).join("; ") || "-") + "</td><td><a class='btn btn-dark btn-sm' href='#/case/" + esc(c.cnr) + "/registry'>Review</a></td></tr>").join("") || "<tr><td colspan='4' class='empty'>No filings awaiting scrutiny.</td></tr>") + "</tbody></table>", "", true) +
        panel("Delay monitor", '<table class="tbl"><thead><tr><th>Case</th><th>Stage</th><th>Next date</th><th>Flags</th></tr></thead><tbody>' + (flagged.map((c) => "<tr><td><a class='t' href='#/case/" + esc(c.cnr) + "'>" + esc(c.title) + "</a></td><td>" + c.stage + ". " + esc(stageName(c.stage)) + "</td><td>" + fmt(c.nextHearing) + "</td><td>" + flagBadges(c.flags) + "</td></tr>").join("") || "<tr><td colspan='4' class='empty'>No delay flags.</td></tr>") + "</tbody></table>", "", true) +
        panel("All cases", '<table class="tbl"><thead><tr><th>Case</th><th>CNR</th><th>Stage</th><th>Next date</th></tr></thead><tbody>' + cases.map((c) => "<tr><td><a class='t' href='#/case/" + esc(c.cnr) + "'>" + esc(c.title) + "</a><div class='s'>" + esc(partiesPlain(c)) + "</div></td><td>" + esc(c.cnr) + "</td><td>" + c.stage + ". " + esc(stageName(c.stage)) + "</td><td>" + fmt(c.nextHearing) + "</td></tr>").join("") + "</tbody></table>", "", true) +
        "</div><aside>" +
        panel("Publish an announcement", '<form data-form="announcement"><div class="field"><label for="an-cat">Category</label><select id="an-cat" name="category">' + C.ANN_CATEGORIES.map((c) => "<option>" + esc(c) + "</option>").join("") + '</select></div><div class="field"><label for="an-title">Title</label><input id="an-title" name="title" type="text" required maxlength="200"></div><div class="field"><label for="an-body">Notice text</label><textarea id="an-body" name="body" required maxlength="2000"></textarea></div><button class="btn btn-primary" type="submit">' + icon("megaphone") + "Publish</button></form>") +
        panel("Recent announcements", annCompact(anns)) + accountsPanel() + "</aside></div>";
      loadLegalAid(); loadUsers();
    }
  }

  function viewNewCase(linked) {
    const s = session();
    if (!s || s.role !== "Advocate") { location.hash = "#/dashboard"; toast("Only an advocate can open a case for a client."); return; }
    const clients = API.AWS_MODE ? null : API.demoUsers().filter((u) => u.role === "Litigant");
    main.innerHTML = pageHead("Open a new case", "Open the case after consultation with your client. You prepare and file it; the client follows its progress.", '<a href="#/dashboard">Dashboard</a> / New case') +
      '<div class="container dash"><div class="dash-grid"><div>' + panel("Case details", '<form data-form="new-case">' +
      (linked ? '<div class="banner info">' + icon("gavel") + "<div><b>Execution petition</b> to enforce the decree in case " + esc(linked) + '. The client must be your party in that case.</div></div><input type="hidden" name="linkedCnr" value="' + esc(linked) + '">' : "") +
      '<div class="field"><label for="nc-client">Client</label>' + (clients ? '<select id="nc-client" name="clientUid" required>' + clients.map((c) => '<option value="' + esc(c.uid) + '">' + esc(c.name) + " (" + esc(c.uid) + ")</option>").join("") + "</select>" : '<input id="nc-client" name="clientUid" type="text" required maxlength="64">') +
      '<span class="hint">The client\'s user ID, issued by the Registry.</span></div>' +
      '<div class="form-row"><div class="field"><label for="nc-type">Case type</label><select id="nc-type" name="caseType">' + (linked ? ["Execution Petition"] : ["Original Suit", "Original Petition", "Miscellaneous Petition", "Execution Petition", "Appeal"]).map((x) => "<option>" + x + "</option>").join("") + '</select></div>' +
      '<div class="field"><label for="nc-title">Case title</label><input id="nc-title" name="title" type="text" required maxlength="120" value="To be numbered on registration"></div></div>' +
      '<div class="field"><label for="nc-court">Court</label><input id="nc-court" name="court" type="text" required maxlength="120" value="Principal Court, Sample District"></div>' +
      '<div class="form-row"><div class="field"><label for="nc-our">Your client is the</label><select id="nc-our" name="ourLabel">' + (linked ? ["Decree holder"] : ["Plaintiff", "Petitioner", "Appellant", "Decree holder", "Applicant"]).map((x) => "<option>" + x + "</option>").join("") + '</select></div>' +
      '<div class="field"><label for="nc-otherlabel">Opposite party is the</label><select id="nc-otherlabel" name="otherLabel">' + (linked ? ["Judgment debtor"] : ["Defendant", "Respondent", "Judgment debtor", "Opposite party"]).map((x) => "<option>" + x + "</option>").join("") + "</select></div></div>" +
      '<div class="field"><label for="nc-other">Name of the opposite party</label><input id="nc-other" name="otherName" type="text" required maxlength="120"></div>' +
      '<button class="btn btn-primary" type="submit">' + icon("briefcase") + "Open case for preparation</button></form>") +
      "</div><aside>" + panel("What happens next", '<ol class="list-plain"><li>The case opens at Stage 1 (Consultation), visible only to you and your client.</li><li>Record the background analysis and upload the drafted documents.</li><li>When the filing checklist is complete, you file the case before the court.</li><li>The Registry then scrutinises the filing and lists it before a Judge.</li></ol>') + "</aside></div></div>";
  }

  /* ------------------------------------------------------------ case room */
  const TABS = {
    Litigant: [["status", "Case status"], ["prepare", "Case preparation"], ["trial", "Trial & judgment"], ["orders", "Orders & notices"], ["documents", "Documents"], ["messages", "Messages with advocate"], ["assistant", "Ask about my case"]],
    Advocate: [["status", "Case status"], ["prepare", "Case preparation"], ["trial", "Trial & judgment"], ["orders", "Orders & notices"], ["documents", "Documents & requests"], ["messages", "Messages with client"], ["assistant", "Case assistant"]],
    Judge: [["brief", "Case brief"], ["proceedings", "Proceedings & orders"], ["trial", "Issues, evidence & judgment"], ["documents", "Documents on record"], ["assistant", "Case assistant"], ["audit", "Audit record"]],
    Registry: [["brief", "Case brief"], ["registry", "Registry actions"], ["trial", "Issues & evidence"], ["documents", "Documents on record"], ["audit", "Audit record"]],
  };

  async function viewCase(cnr, tab) {
    const s = session();
    if (!s || !s.uid) { location.hash = "#/"; openLogin("Please sign in to view the case."); return; }
    const tabs = TABS[s.role];
    const asked = tab;
    tab = tabs.some((t) => t[0] === tab) ? tab : tabs[0][0];
    state.cnr = cnr; state.tab = tab;
    if (!state.caseData || state.caseData.case.cnr !== cnr) main.innerHTML = '<div class="container loading">Loading case&hellip;</div>';
    let d;
    try { d = await API.getCase(cnr); } catch (e) { main.innerHTML = '<div class="container dash"><div class="banner warn">' + icon("flag") + "<div>" + esc(e.message) + ' <a href="#/dashboard">Return to dashboard</a></div></div></div>'; if (e.status === 401) fail(e); return; }
    state.caseData = d;
    const m = d.case;
    if (!m.filed && !asked && tabs.some((t) => t[0] === "prepare")) tab = state.tab = "prepare";
    main.innerHTML =
      '<section class="case-head"><div class="container"><div class="crumbs" style="color:var(--muted)"><a href="#/dashboard" style="color:var(--gold-600)">Dashboard</a> / Case</div>' +
      '<div class="row1"><div><h1>' + esc(m.title) + ' ' + (m.sample ? badge("Sample", "sample") : "") + (m.filed ? "" : " " + badge("In preparation · not yet filed", "warn")) + '</h1><div class="parties">' + partiesText(m) + "</div>" +
      '<div class="case-facts"><div><small>' + (m.provisional ? "Reference no." : "CNR") + "</small><b>" + esc(m.cnr) + "</b></div><div><small>Case type</small><b>" + esc(m.caseType) + "</b></div><div><small>Court</small><b>" + esc(m.court) + "</b></div><div><small>Filed on</small><b>" + (m.filedOn ? fmt(m.filedOn) : "Not yet filed") + "</b></div><div><small>Present stage</small><b>" + m.stage + ". " + esc(stageName(m.stage)) + "</b></div></div>" +
      (d.flags.length && s.role !== "Litigant" ? '<div style="margin-top:6px">' + flagBadges(d.flags) + "</div>" : "") + "</div>" +
      '<div class="next-box"><small>Next date of hearing</small><b>' + fmt(m.nextHearing) + "</b><div class='s' style='font-size:.82rem;color:var(--muted)'>" + (m.nextHearing ? inDays(m.nextHearing) : (m.outcome ? "Judgment delivered " + fmt(m.outcome.at) : "To be fixed by the Court")) + "</div>" +
      (m.nextHearing && daysUntil(m.nextHearing) >= 0 ? '<button class="btn btn-ghost btn-sm" style="margin-top:8px" data-action="ics-case">' + icon("calendar") + "Add to calendar</button>" : "") + "</div></div>" +
      '<nav class="tabs" aria-label="Case sections">' + tabs.map((t) => '<a href="#/case/' + esc(cnr) + "/" + t[0] + '" class="' + (t[0] === tab ? "active" : "") + '">' + txt(t[1]) + "</a>").join("") + "</nav></div></section>" +
      '<div class="container case-body" id="case-body"></div>';
    const body = document.getElementById("case-body");
    const R = { trial: tabTrial, assistant: tabAssistant, prepare: tabPrepare, status: tabStatus, orders: tabOrders, documents: tabDocuments, messages: tabMessages, brief: tabBrief, proceedings: tabProceedings, registry: tabRegistry, audit: tabAudit };
    body.innerHTML = R[tab](d, s);
    if (tab === "audit") loadAudit(cnr);
    if (tab === "registry") API.listUsers().then((u) => { const dl = document.getElementById("mb-users"); if (dl) dl.innerHTML = u.filter((x) => x.role !== "Registry").map((x) => '<option value="' + esc(x.uid) + '">' + esc(x.name + " · " + x.role) + "</option>").join(""); }).catch(() => {});
    if (tab === "messages") { const c = document.querySelector(".chat"); if (c) c.scrollTop = c.scrollHeight; }
  }

  function stepper(d) {
    const first = {};
    d.events.forEach((e) => { if (!first[e.stage]) first[e.stage] = e.at; });
    return '<ol class="stepper">' + C.STAGES.map((st) => {
      const cls = st.n < d.case.stage ? "done" : st.n === d.case.stage ? "current" : "upcoming";
      return '<li class="' + cls + '"><span class="mark">' + (cls === "done" ? "&#10003;" : st.n) + '</span><span class="label"><b>' + esc(st.title) + "</b>" +
        (cls === "current" ? "<small>Present stage" + (first[st.n] ? " since " + fmt(first[st.n]) : "") + "</small>" : first[st.n] ? "<small>" + fmt(first[st.n]) + "</small>" : "") + "</span></li>";
    }).join("") + "</ol>";
  }
  function history(d) {
    return '<ul class="timeline">' + d.events.slice().reverse().map((e) => '<li><span class="when">' + fmt(e.at) + "</span><span>" + txt(e.text) + (e.reason ? " " + badge("Reason: " + e.reason, "warn") : "") + '<br><span class="s" style="font-size:.78rem;color:var(--muted)">Stage ' + e.stage + ": " + esc(stageName(e.stage)) + "</span></span></li>").join("") + "</ul>";
  }
  function presentStage(m) {
    const st = C.STAGES[m.stage - 1];
    return panel("Present stage: " + esc(st.title), "<p>" + esc(st.summary) + "</p>" + (st.points.length ? '<div style="display:flex;flex-wrap:wrap;gap:6px">' + st.points.map((p) => badge(p)).join("") + "</div>" : "") +
      '<p style="margin:12px 0 0;font-size:.85rem"><a href="#/stages/' + st.n + '">About all stages</a></p>');
  }
  function ackSummary(d, n) {
    const parties = (d.case.members || []).filter((x) => x.role === "Advocate" || x.role === "Litigant");
    return parties.map((p) => ((n.acks || {})[p.uid] ? badge(p.name + ": acknowledged", "ok") : badge(p.name + ": not acknowledged", "warn"))).join(" ");
  }

  const BACKGROUND = [
    ["facts", "Facts of the case", "What happened, in order, with dates."],
    ["evidence", "Available evidence", "Documents, witnesses and other proof available."],
    ["remedies", "Legal remedies", "Relief to be sought and the legal grounds."],
    ["jurisdiction", "Jurisdiction", "Why this court is competent to hear the case."],
    ["assessment", "Chances of success (advocate's assessment)", "Strengths, risks and gaps to be addressed."],
  ];
  function tabPrepare(d, s) {
    const m = d.case, prep = d.preparation || { background: {}, courtFeePaid: false }, bg = prep.background || {};
    const ready = d.readiness || { items: [], ready: false };
    const editable = s.role === "Advocate" && !m.filed;
    const checklist = '<ul class="checklist">' + ready.items.map((i) => "<li><span>" + esc(i.item) + "</span>" + (i.done ? badge("Done", "ok") : badge("Pending", "warn")) + "</li>").join("") + "</ul>";
    const intro = m.filed
      ? '<div class="banner info">' + icon("check") + "<div>This case was filed before the court by the advocate on " + fmt(m.filedOn) + ". The preparation record below is confidential to the advocate and the client.</div></div>"
      : s.role === "Advocate"
        ? '<div class="banner info">' + icon("briefcase") + "<div><b>You file this case, not the client.</b> Record your background analysis, upload the drafted pleading, affidavit and vakalatnama under Documents, confirm the court fee, then file. Your client can follow progress and send you supporting papers.</div></div>"
        : '<div class="banner info">' + icon("user") + "<div><b>Your advocate is preparing this case and will file it before the court.</b> You do not need to file anything yourself. Upload any supporting papers your advocate asks for under Documents, and use Messages for questions.</div></div>";
    const form = editable
      ? '<form data-form="prepare">' + BACKGROUND.map((b) => '<div class="field"><label for="bg-' + b[0] + '">' + b[1] + '</label><textarea id="bg-' + b[0] + '" name="' + b[0] + '" maxlength="4000" placeholder="' + esc(b[2]) + '">' + esc(bg[b[0]] || "") + "</textarea></div>").join("") +
        '<div class="field" style="flex-direction:row;align-items:center;gap:10px"><input id="bg-fee" name="courtFeePaid" type="checkbox"' + (prep.courtFeePaid ? " checked" : "") + ' style="width:18px;height:18px"><label for="bg-fee" style="margin:0">Court fee paid</label></div>' +
        '<button class="btn btn-dark" type="submit">Save preparation</button></form>'
      : (BACKGROUND.some((b) => bg[b[0]]) ? '<table class="tbl"><tbody>' + BACKGROUND.map((b) => "<tr><td class='s' style='width:34%'>" + b[1] + "</td><td>" + txt(bg[b[0]] || "Not yet recorded") + "</td></tr>").join("") + "</tbody></table>" : '<p class="empty">The advocate has not yet recorded the background analysis.</p>');
    const fileBox = editable
      ? '<button class="btn btn-primary" style="width:100%;margin-top:14px" data-action="file-case"' + (ready.ready ? "" : " disabled") + ">" + icon("gavel") + "File before court</button>" +
        '<p class="hint" style="font-size:.8rem;color:var(--muted);margin:10px 0 0">Filing places the pleading, affidavit and vakalatnama on the court record and sends the case to Registry scrutiny. Supporting papers from the client stay confidential.</p>' +
        '<p style="margin:10px 0 0;font-size:.85rem"><a href="#/case/' + esc(m.cnr) + '/documents">Upload drafted documents</a></p>'
      : "";
    return intro + '<div class="dash-grid"><div>' + panel("Background analysis (Step 1: consultation)", form, editable ? "" : badge("Confidential")) + "</div><aside>" +
      panel(m.filed ? "Filing checklist (completed)" : "Filing checklist", checklist + fileBox) +
      panel("Steps before filing", '<ol class="list-plain"><li><b>Consultation:</b> facts, evidence, remedies, jurisdiction, chances of success.</li><li><b>Drafting:</b> plaint or petition with facts, legal grounds and relief sought.</li><li><b>Filing:</b> main pleading, supporting documents, affidavit, vakalatnama and court fee.</li></ol>') +
      "</aside></div>";
  }

  function tabStatus(d, s) {
    const m = d.case, steps = [];
    if (s.role === "Litigant") {
      d.requests.filter((r) => r.status === "Requested").forEach((r) => steps.push(["warn", "Provide: " + r.title + " (due " + fmt(r.due) + ")", "documents"]));
      d.notices.filter((n) => !n.myAck).forEach(() => steps.push(["warn", "Acknowledge the official notice", "orders"]));
      if (m.nextHearing) steps.push(["", "Attend or stay in touch with your advocate for the hearing on " + fmt(m.nextHearing), "status"]);
    } else {
      d.requests.filter((r) => r.status === "Requested").forEach((r) => steps.push([daysUntil(r.due) < 0 ? "bad" : "warn", "Pending from client: " + r.title + " (due " + fmt(r.due) + ")", "documents"]));
      d.requests.filter((r) => r.status === "Submitted").forEach((r) => steps.push(["", "Verify document submitted by client: " + r.title, "documents"]));
      d.notices.filter((n) => !n.myAck).forEach(() => steps.push(["warn", "Acknowledge the official notice", "orders"]));
      const clients = (m.members || []).filter((x) => x.role === "Litigant" && x.side === d.mySide);
      d.notices.forEach((n) => clients.filter((c) => !(n.acks || {})[c.uid]).forEach((c) => steps.push(["warn", c.name + " has not acknowledged a notice dated " + fmt(n.at), "orders"])));
    }
    return '<div class="two-col"><div>' + panel("Stages of this case", stepper(d)) + "</div><div>" + presentStage(m) +
      panel(s.role === "Litigant" ? "Your next steps" : "Action items", steps.length ? '<ul class="suggest">' + steps.map((x) => '<li><span class="dot ' + x[0] + '"></span><span>' + txt(x[1]) + ' <a href="#/case/' + esc(m.cnr) + "/" + x[2] + '">Open</a></span></li>').join("") + "</ul>" : '<p class="empty">Nothing pending.</p>') +
      (s.role === "Litigant" ? legalAidPanel(d) : "") +
      panel("Case history", history(d)) + "</div></div>";
  }

  function orderCards(d, s) {
    if (!d.orders.length) return '<p class="empty">No orders have been passed yet.</p>';
    return d.orders.map((o) => '<div class="order"><div class="order-h"><h4>' + esc(o.title) + "</h4><span class='s' style='font-size:.82rem;color:var(--muted)'>" + fmt(o.at) + "</span></div>" +
      '<div class="official"><span class="official-lbl">Court order &middot; official record</span>' + txt(o.text) + "</div>" +
      ((s.role === "Litigant" || s.role === "Advocate") ? translateRow("order", o.id) : "") +
      (o.explanation ? '<div class="explain"><span class="explain-lbl">Plain-language explanation &middot; ' + esc(o.explanationBy || "") + " &middot; for understanding only, not the court order</span>" + txt(o.explanation) + "</div>"
        : (s.role === "Litigant" || s.role === "Advocate") ? '<div style="margin:0 16px 14px"><button class="btn btn-ghost btn-sm" data-action="explain" data-oid="' + esc(o.id) + '">Request plain-language explanation</button></div>' : "") +
      "</div>").join("");
  }
  function tabOrders(d, s) {
    const party = s.role === "Litigant" || s.role === "Advocate";
    return '<div class="banner info">' + icon("gavel") + "<div>Orders and notices form the official court record. Explanations are provided for understanding only and do not replace the order.</div></div>" +
      '<div class="grid-2" style="align-items:start"><div>' + panel("Official notices", d.notices.length ? d.notices.map((n) => '<div class="notice"><div><p>' + txt(n.text) + '</p><div class="s">Issued ' + fmtTime(n.at) + "</div>" + (s.role === "Advocate" ? '<div style="margin-top:6px">' + ackSummary(d, n) + "</div>" : "") + "</div><div>" +
        (party ? translateRow("notice", n.id) : "") + (party ? (n.myAck ? badge("Acknowledged " + fmt(n.myAck), "ok") : '<button class="btn btn-primary btn-sm" data-action="ack" data-nid="' + esc(n.id) + '">' + icon("check") + "Acknowledge receipt</button>") : "") + "</div></div>").join("") : '<p class="empty">No notices.</p>', "", true) +
      "</div><div>" + panel("Orders", orderCards(d, s)) + "</div></div>";
  }

  function docTable(d, s) {
    const label = (doc) => doc.visibility === "record" ? badge("Filed on record", "dark") : badge("Shared within " + (doc.side === d.mySide ? "your side" : "side") + " only", "");
    return '<table class="tbl"><thead><tr><th>Document</th><th>Type</th><th>Visibility</th><th>Uploaded</th><th></th></tr></thead><tbody>' +
      (d.documents.map((doc) => "<tr><td class='t'>" + esc(doc.name) + "</td><td>" + esc(doc.docType) + "</td><td>" + label(doc) + "</td><td>" + esc(doc.byName || doc.by) + "<div class='s'>" + fmt(doc.at) + "</div></td><td><button class='btn btn-ghost btn-sm' data-action='open-doc' data-did='" + esc(doc.id) + "'>" + icon("eye") + "Open</button></td></tr>").join("") || "<tr><td colspan='5' class='empty'>No documents.</td></tr>") +
      "</tbody></table>";
  }
  function tabDocuments(d, s) {
    const party = d.permissions.upload;
    if (!party) return '<div class="banner lock">' + icon("lock") + "<div>Only documents filed on the court record are shown. Private documents shared between an advocate and the client are not visible to the " + (s.role === "Judge" ? "Court" : "Registry") + ".</div></div>" + panel("Documents on record", docTable(d, s), "", true);
    const reqStatus = { Requested: "warn", Submitted: "", Verified: "ok" };
    const reqs = d.requests.length ? '<ul class="checklist">' + d.requests.map((r) => "<li><span><b>" + esc(r.title) + "</b><br><span class='s' style='font-size:.8rem;color:var(--muted)'>Due " + fmt(r.due) + (r.status === "Requested" && daysUntil(r.due) < 0 ? " &middot; overdue" : "") + "</span></span><span style='display:flex;gap:8px;align-items:center'>" + badge(r.status, reqStatus[r.status]) +
      (s.role === "Litigant" && r.status === "Requested" ? "<button class='btn btn-primary btn-sm' data-action='req-status' data-rid='" + esc(r.id) + "' data-status='Submitted'>Mark as submitted</button>" : "") +
      (s.role === "Advocate" && r.status === "Submitted" ? "<button class='btn btn-dark btn-sm' data-action='req-status' data-rid='" + esc(r.id) + "' data-status='Verified'>Mark verified</button>" : "") + "</span></li>").join("") + "</ul>" : '<p class="empty">No document requests.</p>';
    const reqForm = s.role === "Advocate" ? '<form data-form="request" style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line)"><div class="form-row"><div class="field"><label for="rq-title">Document required from client</label><input id="rq-title" name="title" type="text" list="doc-suggest" required maxlength="300"><datalist id="doc-suggest">' + C.DOCUMENTS_REQUIRED.map((x) => "<option value='" + esc(x) + "'>").join("") + '</datalist></div><div class="field"><label for="rq-due">Due date</label><input id="rq-due" name="due" type="date" required min="' + today() + '"></div></div><button class="btn btn-primary btn-sm" type="submit">Send request to client</button></form>' : "";
    const upload = '<form data-form="upload"><div class="form-row"><div class="field"><label for="up-file">File</label><input id="up-file" name="file" type="file" required></div><div class="field"><label for="up-type">Document type</label><select id="up-type" name="docType">' + C.DOC_TYPES.map((x) => "<option>" + esc(x) + "</option>").join("") + "</select></div></div>" +
      (s.role === "Advocate" && !d.case.filed ? '<p class="hint" style="font-size:.8rem;color:var(--muted)">Before filing, uploads stay between you and your client. Filing places the pleading, affidavit and vakalatnama on the court record.</p>' : "") +
      (s.role === "Advocate" && d.case.filed ? '<div class="field"><label for="up-vis">Visibility</label><select id="up-vis" name="visibility"><option value="side">Share with my client only</option><option value="record">File on the court record (visible to the Court and all parties)</option></select></div>' : '<p class="hint" style="font-size:.8rem;color:var(--muted)">Your upload is shared with your advocate only. Your advocate decides what is filed in court.</p>') +
      '<button class="btn btn-primary btn-sm" type="submit">' + icon("upload") + "Upload</button></form>";
    return '<div class="dash-grid"><div>' + panel("Documents", docTable(d, s), "", true) + panel("Upload a document", upload) + "</div><aside>" +
      panel(s.role === "Litigant" ? "Documents requested by your advocate" : "Requests to client", reqs + reqForm) +
      panel("Documents usually required", '<ul class="list-plain">' + C.DOCUMENTS_REQUIRED.map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul>") + "</aside></div>";
  }

  function tabMessages(d, s) {
    const other = counterpart(s.role);
    return '<div class="banner lock">' + icon("lock") + "<div><b>Confidential channel.</b> Visible only to you and your " + other + " on the same side of this case. It is not part of the court record and is not visible to the Court, the Registry or the opposite party.</div></div>" +
      '<div class="panel"><div class="chat" aria-live="polite">' + (d.messages.map((m) => '<div class="msg' + (m.from === s.uid ? " mine" : "") + '"><div class="by">' + esc(m.fromName) + " &middot; " + fmtTime(m.at) + "</div>" + txt(m.text) + "</div>").join("") || '<p class="empty">No messages yet.</p>') + "</div>" +
      '<form class="chat-form" data-form="message"><label class="sr-only" for="msg-text">Message</label><input id="msg-text" name="text" type="text" placeholder="Write to your ' + other + '&hellip;" required maxlength="2000" autocomplete="off"><button class="btn btn-primary" type="submit">' + icon("chat") + "Send</button></form></div>";
  }

  function particulars(d) {
    const m = d.case;
    return '<table class="tbl"><tbody>' + (m.parties || []).map((p) => {
      const advs = (m.members || []).filter((x) => x.role === "Advocate" && x.side === p.side).map((x) => x.name);
      return "<tr><td class='s' style='width:38%'>" + esc(p.label) + "</td><td><span class='t'>" + esc(p.name) + "</span><div class='s'>" + (advs.length ? "Represented by " + esc(advs.join(", ")) : "No advocate on record") + "</div></td></tr>";
    }).join("") + "<tr><td class='s'>Adjournments</td><td>" + (m.adjournments || 0) + "</td></tr><tr><td class='s'>Scrutiny</td><td>" + badge(m.scrutiny.status, m.scrutiny.status === "Cleared" ? "ok" : "bad") + (m.scrutiny.defects && m.scrutiny.defects.length ? "<div class='s'>" + esc(m.scrutiny.defects.join("; ")) + "</div>" : "") + "</td></tr>" +
      "<tr><td class='s'>Service of summons</td><td>" + badge(m.service.status, m.service.status === "Served" ? "ok" : m.service.status === "Not applicable" ? "" : "warn") + (m.service.note ? "<div class='s'>" + esc(m.service.note) + "</div>" : "") + "</td></tr></tbody></table>";
  }
  function tabBrief(d, s) {
    return '<div class="two-col"><div>' + panel("Case particulars", particulars(d), "", true) +
      panel("Pending matters", d.flags.length ? '<ul class="suggest">' + d.flags.map((f) => '<li><span class="dot warn"></span><span>' + esc(f) + "</span></li>").join("") + "</ul>" : '<p class="empty">No delay flags.</p>') +
      panel("Notice acknowledgements", d.notices.length ? d.notices.map((n) => '<div style="padding:8px 0;border-bottom:1px solid #f0e8da"><div style="font-size:.88rem">' + txt(n.text) + '</div><div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:4px">' + ackSummary(d, n) + "</div></div>").join("") : '<p class="empty">No notices.</p>') +
      "</div><div>" + presentStage(d.case) + panel("Procedural history", history(d)) + panel("Orders passed", orderCards(d, s)) + "</div></div>";
  }
  function tabProceedings(d) {
    const m = d.case;
    return '<div class="grid-2" style="align-items:start"><div>' + panel("Record proceedings", '<form data-form="proceeding"><div class="field"><label for="pr-sum">Proceedings of the day</label><textarea id="pr-sum" name="summary" required maxlength="2000" placeholder="e.g. Plaintiff\'s witness examined in chief. Cross-examination deferred."></textarea></div>' +
      '<div class="form-row"><div class="field"><label for="pr-stage">Stage after this hearing</label><select id="pr-stage" name="stage">' + C.STAGES.map((st) => "<option value='" + st.n + "'" + (st.n === m.stage ? " selected" : "") + ">" + st.n + ". " + esc(st.title) + "</option>").join("") + '</select></div><div class="field"><label for="pr-next">Next date of hearing</label><input id="pr-next" name="nextHearing" type="date" min="' + today() + '"></div></div>' +
      '<div class="field"><label for="pr-reason">If adjourned, reason</label><select id="pr-reason" name="reason"><option value="">Not adjourned</option>' + C.ADJOURN_REASONS.map((r) => "<option>" + esc(r) + "</option>").join("") + '</select><span class="hint">Recorded for the delay monitor.</span></div>' +
      '<button class="btn btn-dark" type="submit">' + icon("gavel") + "Record and notify parties</button></form>") + "</div><div>" +
      panel("Pass an order", '<form data-form="order"><div class="field"><label for="or-title">Title</label><input id="or-title" name="title" type="text" required maxlength="200" placeholder="e.g. Order on interim application"></div><div class="field"><label for="or-text">Order</label><textarea id="or-text" name="text" required maxlength="8000" style="min-height:150px;font-family:var(--serif)"></textarea></div><button class="btn btn-dark" type="submit">' + icon("file") + "Pass order and notify parties</button></form>") +
      "</div></div>" + panel("Orders passed", orderCards(d, { role: "Judge" }));
  }
  function tabRegistry(d) {
    const m = d.case;
    return '<div class="grid-2" style="align-items:start"><div>' + panel("Scrutiny of filing", '<form data-form="scrutiny"><div class="field"><label for="sc-status">Result</label><select id="sc-status" name="status"><option' + (m.scrutiny.status === "Defects noted" ? " selected" : "") + '>Defects noted</option><option' + (m.scrutiny.status === "Cleared" ? " selected" : "") + '>Cleared</option></select></div>' +
      '<div class="field"><label for="sc-defects">Defects (one per line)</label><textarea id="sc-defects" name="defects">' + esc((m.scrutiny.defects || []).join("\n")) + '</textarea><span class="hint">Documentation, court fee, filing defects, jurisdiction issues. Clearing scrutiny lists the case.</span></div>' +
      (m.provisional ? '<div class="field"><label for="sc-num">Register as (case number), when clearing</label><input id="sc-num" name="caseNumber" type="text" maxlength="80" placeholder="e.g. O.S. No. 512/2026"></div>' : "") +
      ((m.members || []).some((x) => x.role === "Judge") ? "" : '<div class="field"><label for="sc-judge">Assign to Judge (user ID), when clearing</label><input id="sc-judge" name="judgeUid" type="text" maxlength="64" placeholder="' + (API.AWS_MODE ? "" : "e.g. judge1") + '"></div>') + '<button class="btn btn-dark" type="submit">Save scrutiny result</button></form>') + "</div><div>" +
      panel("Service of notice / summons", '<form data-form="service"><div class="field"><label for="sv-status">Status</label><select id="sv-status" name="status">' + ["Pending", "Served", "Not served"].map((x) => "<option" + (m.service.status === x ? " selected" : "") + ">" + x + "</option>").join("") + '</select></div><div class="field"><label for="sv-note">Mode and remarks</label><input id="sv-note" name="note" type="text" maxlength="500" value="' + esc(m.service.note) + '" placeholder="e.g. Served by registered post on the respondent"></div><button class="btn btn-dark" type="submit">Save service status</button></form>') +
      panel("Link a party or advocate", '<form data-form="member"><p class="hint" style="font-size:.84rem;color:var(--muted);margin-top:0">Use when the opposite party or their advocate enters appearance (Stage 7), or to add a judge. The account must already exist.</p><div class="form-row"><div class="field"><label for="mb-uid">User ID</label><input id="mb-uid" name="uid" type="text" required maxlength="64" list="mb-users" autocomplete="off"><datalist id="mb-users"></datalist></div><div class="field"><label for="mb-side">Side</label><select id="mb-side" name="side">' + (m.parties || []).map((p) => '<option value="' + esc(p.side) + '"' + (p.side === "R" ? " selected" : "") + ">" + esc(p.label) + " (" + esc(p.name) + ")</option>").join("") + '</select><span class="hint">Ignored for a judge.</span></div></div><button class="btn btn-dark" type="submit">' + icon("user") + "Link to case</button></form>") +
      "</div></div>" + panel("Case particulars", particulars(d), "", true);
  }
  function tabAudit() { return panel("Audit record", '<div id="audit-box"><p class="loading">Loading&hellip;</p></div>', '<span style="display:flex;gap:8px;align-items:center">' + badge("Every view and action is recorded") + '<button class="btn btn-ghost btn-sm" data-action="audit-csv">Download CSV</button></span>', true); }
  async function loadAudit(cnr) {
    try {
      const rows = await API.audit(cnr);
      state.auditRows = rows;
      document.getElementById("audit-box").innerHTML = '<table class="tbl"><thead><tr><th>Time</th><th>User</th><th>Role</th><th>Action</th></tr></thead><tbody>' + (rows.map((a) => "<tr><td>" + fmtTime(a.at) + "</td><td>" + esc(a.uid) + "</td><td>" + esc(ROLE_LABEL[a.role] || a.role) + "</td><td>" + esc(a.action) + "</td></tr>").join("") || "<tr><td colspan='4' class='empty'>No entries.</td></tr>") + "</tbody></table>";
    } catch (e) { fail(e); }
  }


  /* ------------------------------------------------------------ v2: trial, judgment, appeal, execution */
  const WITNESS_STATUS = ["Listed", "Examination-in-chief done", "Cross-examination done", "Discharged", "Absent"];
  function sideName(m, side) { const p = (m.parties || []).find((x) => x.side === side); return p ? p.label : side; }
  function tabTrial(d, s) {
    const m = d.case, P = d.permissions;
    const issues = (m.issues || []).length ? '<ol class="issues">' + m.issues.map((i) => "<li>" + esc(i) + "</li>").join("") + "</ol>" : '<p class="empty">Issues have not been framed yet (Stage 9).</p>';
    const issueForm = P.issues ? '<form data-form="issues" style="margin-top:14px;padding-top:14px;border-top:1px solid var(--line)"><div class="field"><label for="is-text">' + ((m.issues || []).length ? "Re-frame" : "Frame") + ' issues (one per line)</label><textarea id="is-text" name="issues" required maxlength="5000">' + esc((m.issues || []).join("\n")) + '</textarea><span class="hint">Every party is notified.</span></div><button class="btn btn-dark btn-sm" type="submit">' + icon("gavel") + "Record issues</button></form>" : "";
    const wcls = { Listed: "", "Examination-in-chief done": "ok", "Cross-examination done": "ok", Discharged: "dark", Absent: "warn" };
    const wit = '<table class="tbl"><thead><tr><th>Witness</th><th>For</th><th>Status</th>' + (P.witnessStatus ? "<th>Record</th>" : "") + "</tr></thead><tbody>" +
      (d.witnesses.map((w) => "<tr><td><span class='t'>" + esc(w.name) + "</span><div class='s'>" + esc(w.kind) + "</div></td><td>" + esc(sideName(m, w.side)) + "</td><td>" + badge(w.status, wcls[w.status]) + "</td>" +
        (P.witnessStatus ? "<td><span class='wit-cell'><select aria-label='Status for " + esc(w.name) + "' id='ws-" + esc(w.id) + "'>" + WITNESS_STATUS.map((x) => "<option" + (x === w.status ? " selected" : "") + ">" + x + "</option>").join("") + "</select><button class='btn btn-dark btn-sm' data-action='wit-status' data-wid='" + esc(w.id) + "'>Save</button></span></td>" : "") + "</tr>").join("") ||
        "<tr><td colspan='4' class='empty'>No witnesses listed yet.</td></tr>") + "</tbody></table>";
    const witForm = P.witnessAdd ? '<form data-form="witness" style="padding:14px 16px;border-top:1px solid var(--line)"><div class="form-row"><div class="field"><label for="wt-name">Witness for ' + esc(sideName(m, d.mySide)) + '</label><input id="wt-name" name="name" type="text" required maxlength="120" placeholder="Name (e.g. PW3)"></div><div class="field"><label for="wt-kind">Kind</label><select id="wt-kind" name="kind"><option>Witness</option><option>Expert</option></select></div></div><button class="btn btn-primary btn-sm" type="submit">Add to witness list</button></form>' : "";
    let judgment;
    if (m.outcome) {
      judgment = '<div class="verdict"><small>Judgment delivered on ' + fmt(m.outcome.at) + "</small><b>" + esc(m.outcome.result) + "</b><span>" + (m.outcome.decree ? "Decree drawn (Stage 16)" : "No decree drawn") + '</span></div><p style="font-size:.86rem;margin:10px 0 0">The full judgment and decree are under <a href="#/case/' + esc(m.cnr) + "/" + (s.role === "Judge" ? "proceedings" : s.role === "Registry" ? "brief" : "orders") + '">orders</a>.</p>';
    } else if (P.judgment) {
      judgment = '<form data-form="judgment"><div class="field"><label for="jg-out">Outcome</label><select id="jg-out" name="outcome"><option>Allowed</option><option>Dismissed</option><option>Partly allowed</option></select></div><div class="field"><label for="jg-text">Judgment</label><textarea id="jg-text" name="text" required maxlength="8000" style="min-height:140px;font-family:var(--serif)"></textarea></div>' +
        '<div class="field" style="flex-direction:row;align-items:center;gap:10px"><input id="jg-dec" name="decree" type="checkbox" style="width:auto"><label for="jg-dec" style="margin:0">Draw a decree (Stage 16)</label></div><div class="field"><label for="jg-dtext">Decree</label><textarea id="jg-dtext" name="decreeText" maxlength="4000" placeholder="Required when a decree is drawn"></textarea></div>' +
        '<button class="btn btn-dark" type="submit">' + icon("gavel") + "Deliver judgment and notify parties</button></form>";
    } else judgment = '<p class="empty">Judgment has not been delivered.</p>';
    const post = [];
    if (m.appeal) post.push('<li><span class="dot"></span><span><b>Appeal filed</b> by ' + esc(sideName(m, m.appeal.side)) + " before " + esc(m.appeal.court) + " on " + fmt(m.appeal.filedOn) + (m.appeal.reference ? " (" + esc(m.appeal.reference) + ")" : "") + "</span></li>");
    if (m.execution) post.push('<li><span class="dot"></span><span><b>Execution petition</b> filed on ' + fmt(m.execution.filedOn) + ": <a href='#/case/" + esc(m.execution.cnr) + "'>" + esc(m.execution.cnr) + "</a></span></li>");
    if (m.linkedCnr) post.push('<li><span class="dot"></span><span>This petition executes the decree in <a href="#/case/' + esc(m.linkedCnr) + '">' + esc(m.linkedCnr) + "</a></span></li>");
    const appealForm = P.appeal ? '<form data-form="appeal" style="margin-top:12px"><div class="field"><label for="ap-court">Appellate court</label><input id="ap-court" name="court" type="text" required maxlength="160" placeholder="e.g. Court of the District Judge"></div><div class="form-row"><div class="field"><label for="ap-on">Filed on</label><input id="ap-on" name="filedOn" type="date" required max="' + today() + '"></div><div class="field"><label for="ap-ref">Reference (optional)</label><input id="ap-ref" name="reference" type="text" maxlength="80"></div></div><button class="btn btn-primary btn-sm" type="submit">Record appeal (Stage 18)</button></form>' : "";
    const execBtn = P.execution ? '<a class="btn btn-primary btn-sm" style="margin-top:10px" href="#/new-case/' + esc(m.cnr) + '">' + icon("briefcase") + "Prepare execution petition (Stage 17)</a>" : "";
    return '<div class="two-col"><div>' + panel("Issues for decision", issues + issueForm) +
      "</div><div>" + panel("Witness register", wit + witForm, badge("Stages 10 to 13"), true) + panel("Judgment and decree", judgment, badge("Stages 15 and 16")) +
      panel("After judgment", (post.length ? '<ul class="suggest">' + post.join("") + "</ul>" : '<p class="empty">' + (m.outcome ? "No appeal or execution recorded." : "Available after judgment.") + "</p>") + appealForm + execBtn, badge("Stages 17 and 18")) +
      (s.role === "Litigant" ? '<div class="banner info">' + icon("user") + "<div>Your advocate lists witnesses, files an execution petition or records an appeal on your behalf. Ask in Messages if you have questions.</div></div>" : "") + "</div></div>";
  }

  /* ------------------------------------------------------------ v2: legal aid */
  function legalAidPanel(d) {
    const reqs = d.legalAid || [];
    const list = reqs.length ? '<ul class="checklist">' + reqs.map((r) => "<li><span>" + esc(r.reason) + "<br><span class='s' style='font-size:.8rem;color:var(--muted)'>Requested " + fmt(r.at) + (r.advocateName ? " &middot; Advocate assigned: " + esc(r.advocateName) : "") + (r.note ? " &middot; " + esc(r.note) : "") + "</span></span>" + badge(r.status, r.status === "Assigned" ? "ok" : r.status === "Pending" ? "warn" : "") + "</li>").join("") + "</ul>" : "";
    const pending = reqs.some((r) => r.status === "Pending");
    return panel("Free legal aid", '<p style="font-size:.88rem;margin-top:0">Eligible persons are entitled to free legal services under the Legal Services Authorities Act, 1987. Your request goes to the Registry, which can assign a legal-aid advocate to your side of the case.</p>' + list +
      (pending ? "" : '<form data-form="legal-aid"><div class="field"><label for="la-reason">Reason for the request</label><textarea id="la-reason" name="reason" required maxlength="1000" placeholder="e.g. I cannot afford an advocate."></textarea></div><button class="btn btn-primary btn-sm" type="submit">Request legal aid</button></form>'));
  }

  /* ------------------------------------------------------------ v2: translation (Amazon Translate) */
  const LANGS = [["hi", "हिन्दी Hindi"], ["kn", "ಕನ್ನಡ Kannada"], ["ta", "தமிழ் Tamil"], ["te", "తెలుగు Telugu"], ["mr", "मराठी Marathi"], ["bn", "বাংলা Bengali"], ["ml", "മലയാളം Malayalam"], ["gu", "ગુજરાતી Gujarati"]];
  function translateRow(kind, id) {
    return '<div class="tr-row"><select aria-label="Language" id="tr-' + kind + "-" + esc(id) + '">' + LANGS.map((l) => '<option value="' + l[0] + '">' + l[1] + "</option>").join("") + '</select><button class="btn btn-ghost btn-sm" data-action="translate" data-kind="' + kind + '" data-id="' + esc(id) + '">Translate</button></div><div class="tr-out" id="tro-' + kind + "-" + esc(id) + '" hidden></div>';
  }

  /* ------------------------------------------------------------ v2: case assistant (Amazon Bedrock) */
  const SUGGESTED = { Litigant: ["What is the present stage of my case?", "When is my next hearing and what should I do before it?", "What did the latest order say?", "Which documents are still pending from me?"],
    Advocate: ["Summarise the procedural history with dates.", "What is pending before the next hearing?", "Which witnesses are yet to be examined?", "What did the latest order direct?"],
    Judge: ["What is the status of service of summons?", "Which witnesses remain to be examined?", "How many adjournments and on what grounds?", "What issues are framed?"] };
  function tabAssistant(d, s) {
    return '<div class="dash-grid"><div>' + panel("Ask about this case", (API.AWS_MODE ? "" : '<div class="banner warn" style="margin-top:0">' + icon("flag") + "<div>Demo mode: answers come from a direct lookup of the case record, without AI. On the AWS deployment, Amazon Bedrock answers in plain language from the same record.</div></div>") +
      '<form data-form="ask"><div class="field"><label for="ask-q">Your question</label><textarea id="ask-q" name="question" required maxlength="500" placeholder="Ask in plain words"></textarea></div><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-primary" type="submit">' + icon("chat") + "Ask</button>" +
      (s.role === "Judge" ? '<button type="button" class="btn btn-dark" data-action="ai-brief">' + icon("file") + "Prepare case brief</button>" : "") + '</div></form><div id="ask-out" class="answer" hidden></div>') +
      "</div><aside>" + panel("Suggested questions", '<ul class="list-plain">' + (SUGGESTED[s.role] || []).map((q) => '<li><a href="#" data-action="ask-suggest" data-q="' + esc(q) + '">' + esc(q) + "</a></li>").join("") + "</ul>") +
      panel("Safeguards", '<ul class="list-plain"><li>Answers use only the part of the record you are allowed to see. A judge&rsquo;s assistant never sees confidential advocate&ndash;client material.</li><li>No legal advice and no prediction of the outcome.</li><li>Every question is logged in the audit record.</li><li>The court order remains the only authoritative text.</li></ul>') + "</aside></div>";
  }
  function recordAnswer(d, q, brief) {
    const m = d.case, lo = q.toLowerCase(), out = [];
    const lastOrder = d.orders[0];
    const pending = d.requests.filter((r) => r.status === "Requested");
    const add = (t) => out.push(t);
    const all = brief || !/(next|date|hearing|order|stage|status|document|pending|issue|witness|judg|result|decree|appeal|service|summons|adjourn)/.test(lo);
    if (brief) add("Case: " + m.title + " (" + m.caseType + "), " + m.court + ". Parties: " + partiesPlain(m) + ".");
    if (all || /stage|status/.test(lo)) add("Present stage: " + m.stage + " of 18, " + stageName(m.stage) + ".");
    if (all || /next|date|hearing/.test(lo)) add(m.nextHearing ? "Next date of hearing: " + fmt(m.nextHearing) + " (" + inDays(m.nextHearing).toLowerCase() + ")." : "No next date of hearing is fixed in the record.");
    if (all || /order/.test(lo)) add(lastOrder ? "Latest order (" + fmt(lastOrder.at) + "), " + lastOrder.title + ": " + lastOrder.text : "No order has been passed yet.");
    if ((all && d.permissions.message) || /document|pending/.test(lo)) add(pending.length ? "Documents pending from the client: " + pending.map((r) => r.title + " (due " + fmt(r.due) + ")").join("; ") + "." : "No document requests are pending.");
    if (all || /issue/.test(lo)) add((m.issues || []).length ? "Issues framed: " + m.issues.join(" | ") : "Issues have not been framed.");
    if (all || /witness/.test(lo)) add(d.witnesses.length ? "Witnesses: " + d.witnesses.map((w) => w.name + " (" + w.status + ")").join("; ") + "." : "No witnesses are listed.");
    if (/service|summons/.test(lo) || brief) add("Service of summons: " + m.service.status + (m.service.note ? " (" + m.service.note + ")" : "") + ".");
    if (/adjourn/.test(lo) || brief) add("Adjournments: " + (m.adjournments || 0) + (m.lastReason ? "; last reason recorded: " + m.lastReason : "") + ".");
    if (all || /judg|result|decree|appeal/.test(lo)) add(m.outcome ? "Judgment: " + m.outcome.result + " on " + fmt(m.outcome.at) + (m.outcome.decree ? ", decree drawn." : ".") + (m.appeal ? " Appeal filed before " + m.appeal.court + "." : "") : "Judgment has not been delivered.");
    if (brief && d.flags.length) add("Pending matters: " + d.flags.join("; ") + ".");
    return out;
  }
  function showAnswer(html) { const o = document.getElementById("ask-out"); if (o) { o.hidden = false; o.innerHTML = html; } }
  async function askCase(question, brief) {
    const d = state.caseData; if (!d) return;
    showAnswer('<p class="loading">Preparing the answer&hellip;</p>');
    if (!API.AWS_MODE || !d.permissions.ask) {
      const lines = recordAnswer(d, question || "", brief);
      showAnswer('<span class="explain-lbl">' + (API.AWS_MODE ? "Record lookup (Amazon Bedrock is not enabled on this deployment)" : "Record lookup &middot; demo mode, no AI") + "</span><ul class='list-plain'>" + lines.map((l) => "<li>" + txt(l) + "</li>").join("") + "</ul>");
      return;
    }
    try {
      const r = await API.ask(d.case.cnr, brief ? { mode: "brief" } : { question });
      showAnswer('<span class="explain-lbl">' + esc(r.basis) + "</span><p style='white-space:pre-wrap;margin:0'>" + txt(r.answer) + "</p>");
    } catch (e) { showAnswer('<div class="err">' + esc(e.message) + "</div>"); }
  }

  /* ------------------------------------------------------------ v2: downloads (CSV, calendar) */
  function download(name, text, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: type || "text/plain" }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function csv(rows) { return rows.map((r) => r.map((v) => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"').join(",")).join("\r\n"); }
  function icsFor(list) {
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
    const ev = list.filter((c) => c.nextHearing).map((c) => {
      const d0 = c.nextHearing.replace(/-/g, ""), d1 = new Date(toDate(c.nextHearing).getTime() + 864e5).toISOString().slice(0, 10).replace(/-/g, "");
      return ["BEGIN:VEVENT", "UID:" + c.cnr + "-" + d0 + "@nyaya-samvad", "DTSTAMP:" + stamp, "DTSTART;VALUE=DATE:" + d0, "DTEND;VALUE=DATE:" + d1,
        "SUMMARY:Hearing - " + c.title, "LOCATION:" + String(c.court || "").replace(/[,;]/g, " "), "DESCRIPTION:CNR " + c.cnr + ". Stage " + c.stage + " - " + stageName(c.stage) + ". Confirm with the cause list.", "END:VEVENT"].join("\r\n");
    });
    return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Nyaya Samvad//Prototype//EN", "CALSCALE:GREGORIAN"].concat(ev, ["END:VCALENDAR"]).join("\r\n");
  }

  /* ------------------------------------------------------------ v2: dashboards (cause list, analytics, accounts, legal aid) */
  function causeListPanel(cases, date) {
    const dates = Array.from(new Set(cases.map((c) => c.nextHearing).filter((x) => x && x >= today()))).sort();
    const pick = date || dates[0] || today();
    const rows = cases.filter((c) => c.nextHearing === pick);
    state.causeList = { date: pick, rows };
    return panel("Cause list", '<div style="display:flex;gap:10px;align-items:end;padding:12px 16px;border-bottom:1px solid var(--line);flex-wrap:wrap"><div class="field" style="margin:0"><label for="cl-date">Date</label><input id="cl-date" type="date" value="' + pick + '"></div><span class="s" style="font-size:.84rem;color:var(--muted)">' + rows.length + " matter(s) listed" + (dates.length ? " &middot; listed dates: " + dates.slice(0, 4).map(fmt).join(", ") : "") + '</span><button class="btn btn-ghost btn-sm" data-action="cause-csv" style="margin-left:auto">Download CSV</button></div>' +
      '<table class="tbl"><thead><tr><th>#</th><th>Case</th><th>Stage</th><th>Flags</th><th></th></tr></thead><tbody>' + (rows.map((c, i) => "<tr><td>" + (i + 1) + "</td><td><span class='t'>" + esc(c.title) + "</span><div class='s'>" + esc(partiesPlain(c)) + " &middot; CNR " + esc(c.cnr) + "</div></td><td>" + c.stage + ". " + esc(stageName(c.stage)) + "</td><td>" + (flagBadges(c.flags) || badge("None", "ok")) + "</td><td><a class='btn btn-dark btn-sm' href='#/case/" + esc(c.cnr) + "'>Open</a></td></tr>").join("") || "<tr><td colspan='5' class='empty'>No matters listed on this date.</td></tr>") + "</tbody></table>", "", true);
  }
  function bars(title, rows) {
    const max = Math.max(1, ...rows.map((r) => r[1]));
    return '<div class="bars"><h4>' + title + "</h4>" + rows.map((r) => '<div class="bar-row"><span class="bl">' + esc(r[0]) + '</span><span class="bt"><span style="width:' + Math.round((r[1] / max) * 100) + '%"></span></span><b>' + r[1] + "</b></div>").join("") + "</div>";
  }
  function analyticsPanel(cases) {
    const phase = [["Filing & scrutiny (1-4)", 1, 4], ["Pleadings (5-8)", 5, 8], ["Issues & evidence (9-13)", 9, 13], ["Arguments & judgment (14-16)", 14, 16], ["Execution & appeal (17-18)", 17, 18]];
    const flags = {};
    cases.forEach((c) => (c.flags || []).forEach((f) => { const k = f.replace(/\s*\(\d+\)$/, ""); flags[k] = (flags[k] || 0) + 1; }));
    const adj = cases.reduce((t, c) => t + (c.adjournments || 0), 0);
    return panel("Court analytics", '<div class="grid-2" style="gap:22px">' + bars("Cases by phase", phase.map((p) => [p[0], cases.filter((c) => c.stage >= p[1] && c.stage <= p[2]).length])) +
      bars("Delay flags", Object.keys(flags).length ? Object.entries(flags) : [["No flags", 0]]) + '</div><p class="s" style="font-size:.82rem;color:var(--muted);margin:12px 0 0">Total adjournments recorded: <b>' + adj + "</b> across " + cases.length + " case(s). Figures are computed live from the case records on this platform.</p>", badge("Live"));
  }
  function accountsPanel() {
    return panel("Create an account", '<form data-form="user"><div class="form-row"><div class="field"><label for="us-uid">User ID</label><input id="us-uid" name="uid" type="text" required maxlength="32" pattern="[a-z][a-z0-9_]{2,31}" placeholder="e.g. adv_rao"></div><div class="field"><label for="us-role">Role</label><select id="us-role" name="role"><option>Litigant</option><option>Advocate</option><option>Judge</option><option>Registry</option></select></div></div>' +
      '<div class="field"><label for="us-name">Full name</label><input id="us-name" name="name" type="text" required maxlength="120"></div><div class="field"><label for="us-email">E-mail (for notices)</label><input id="us-email" name="email" type="email" maxlength="160"></div>' +
      '<button class="btn btn-dark" type="submit">' + icon("user") + 'Create account</button></form><div id="user-out"></div><p class="hint" style="font-size:.8rem;color:var(--muted);margin:10px 0 0">The role is fixed on the account. ' + (API.AWS_MODE ? "Amazon Cognito issues a temporary password; the user sets a new one at first sign-in." : "Demo mode: new accounts appear in the sample-account list at sign-in.") + "</p>") +
      panel("User directory", '<div id="users-box"><p class="loading">Loading&hellip;</p></div>', "", true);
  }
  async function loadUsers() {
    try {
      const users = await API.listUsers();
      const box = document.getElementById("users-box"); if (!box) return;
      box.innerHTML = '<table class="tbl"><thead><tr><th>User ID</th><th>Name</th><th>Role</th></tr></thead><tbody>' + users.map((u) => "<tr><td>" + esc(u.uid) + "</td><td class='t'>" + esc(u.name) + "</td><td>" + esc(ROLE_LABEL[u.role] || u.role) + "</td></tr>").join("") + "</tbody></table>";
    } catch (e) { fail(e); }
  }
  async function loadLegalAid() {
    const box = document.getElementById("la-box"); if (!box) return;
    try {
      const [reqs, advs] = await Promise.all([API.listLegalAid(), API.listUsers("Advocate")]);
      box.innerHTML = reqs.length ? reqs.map((r) => '<div class="la-item"><div><b>' + esc(r.name) + "</b> &middot; <a href='#/case/" + esc(r.cnr) + "'>" + esc(r.title) + "</a><div class='s'>" + esc(r.reason) + " &middot; " + fmt(r.at) + "</div></div>" +
        (r.status === "Pending" ? '<form data-form="la-decide" data-rid="' + esc(r.id) + '" class="la-form"><select name="advocateUid" aria-label="Advocate">' + advs.map((a) => '<option value="' + esc(a.uid) + '">' + esc(a.name) + "</option>").join("") + '</select><select name="status" aria-label="Decision"><option>Assigned</option><option>Not eligible</option></select><button class="btn btn-dark btn-sm" type="submit">Decide</button></form>'
          : badge(r.status + (r.advocateName ? ": " + r.advocateName : ""), r.status === "Assigned" ? "ok" : "")) + "</div>").join("") : '<p class="empty">No legal-aid requests.</p>';
    } catch (e) { fail(e); }
  }
  function hearingClashes(cases) {
    const by = {};
    cases.filter((c) => c.nextHearing && daysUntil(c.nextHearing) >= 0).forEach((c) => { (by[c.nextHearing] = by[c.nextHearing] || []).push(c); });
    return Object.entries(by).filter((e) => e[1].length > 1).sort();
  }

  /* ------------------------------------------------------------ v2: alerts */
  async function pollAlerts() {
    const s = session(); const n = document.getElementById("bell-n");
    if (!s || !s.uid || !n) return;
    try { const r = await API.alerts(); n.hidden = !r.unread; n.textContent = r.unread > 9 ? "9+" : r.unread; } catch (e) { /* ignore background errors */ }
  }
  async function toggleAlerts() {
    const pop = document.getElementById("alerts-pop"); if (!pop) return;
    if (!pop.hidden) { pop.hidden = true; return; }
    pop.hidden = false; pop.innerHTML = '<p class="loading" style="padding:12px">Loading&hellip;</p>';
    try {
      const r = await API.alerts();
      pop.innerHTML = "<h4>Alerts</h4>" + (r.alerts.length ? r.alerts.map((a) => '<a class="alert-item' + (a.unread ? " unread" : "") + '" href="' + esc(a.link || "#/dashboard") + '"><span>' + txt(a.text) + "</span><small>" + fmtTime(a.at) + "</small></a>").join("") : '<p class="empty" style="padding:12px">No alerts yet.</p>');
      await API.readAlerts(); pollAlerts();
    } catch (e) { pop.hidden = true; fail(e); }
  }

  /* ------------------------------------------------------------ v2: public case status */
  function viewStatus(cnr) {
    main.innerHTML = pageHead("Case status", "Check the present stage and next date of a filed case using its CNR number. Party names are not shown publicly.", '<a href="#/">Home</a> / Case status') +
      '<div class="container dash"><div class="dash-grid"><div>' + panel("Search by CNR number", '<form data-form="cnr-lookup" class="cnr-form"><label class="sr-only" for="cnr-in">CNR number</label><input id="cnr-in" name="cnr" type="text" required maxlength="16" minlength="16" pattern="[A-Za-z0-9]{16}" placeholder="16-character CNR, e.g. KABN010004212026" value="' + esc(cnr || "") + '" style="text-transform:uppercase"><button class="btn btn-primary" type="submit">Check status</button></form><div id="cnr-out"></div>') +
      "</div><aside>" + panel("About this service", '<ul class="list-plain"><li>Only filed cases are searchable. Cases still being prepared by an advocate are not public.</li><li>Parties and advocates see the full record after signing in.</li><li>Official status is also available on the eCourts services portal.</li></ul>') + "</aside></div></div>";
    if (cnr) lookupCnr(cnr);
  }
  async function lookupCnr(cnr) {
    const out = document.getElementById("cnr-out"); if (!out) return;
    out.innerHTML = '<p class="loading">Searching&hellip;</p>';
    try {
      const r = await API.publicCase(String(cnr).trim().toUpperCase());
      out.innerHTML = '<div class="status-card"><div class="top"><div><h3>' + esc(r.title) + " " + (r.sample ? badge("Sample", "sample") : "") + '</h3><div class="s">CNR ' + esc(r.cnr) + " &middot; " + esc(r.caseType) + " &middot; " + esc(r.court) + "</div></div></div>" +
        '<div class="case-facts"><div><small>Filed on</small><b>' + fmt(r.filedOn) + "</b></div><div><small>Present stage</small><b>" + r.stage + ". " + esc(r.stageName) + "</b></div><div><small>Next date of hearing</small><b>" + (r.outcome ? "Disposed: " + esc(r.outcome) : fmt(r.nextHearing)) + "</b></div></div>" + progress(r.stage) + "</div>";
    } catch (e) { out.innerHTML = '<div class="banner warn">' + icon("flag") + "<div>" + esc(e.message) + "</div></div>"; }
  }

  /* ------------------------------------------------------------ v2: first sign-in password */
  function openNewPassword(ch, message) {
    state.challenge = ch;
    document.querySelector(".login-main").innerHTML = '<button class="close" data-action="close-modal" aria-label="Close">&times;</button><h3>Set a new password</h3><p class="role-note">This is your first sign-in. Replace the temporary password issued by the Registry.</p>' +
      (message ? '<div class="err" role="alert">' + esc(message) + "</div>" : "") +
      '<form data-form="newpass"><div class="field"><label for="np-1">New password</label><input id="np-1" name="p1" type="password" autocomplete="new-password" required minlength="10"><span class="hint">At least 10 characters, with upper-case, lower-case and a number.</span></div><div class="field"><label for="np-2">Confirm new password</label><input id="np-2" name="p2" type="password" autocomplete="new-password" required minlength="10"></div><button class="btn btn-primary" style="width:100%" type="submit">' + icon("lock") + "Set password and sign in</button></form>";
  }

  /* ------------------------------------------------------------ events */
  async function act(promise, okMsg) {
    try { await promise; if (okMsg) toast(okMsg); route(); } catch (e) { fail(e); }
  }
  document.addEventListener("click", (ev) => {
    const el = ev.target.closest("[data-action]");
    if (!el) return;
    const a = el.dataset.action;
    if (a === "backdrop" && ev.target !== el) return;
    ev.preventDefault();
    const cnr = state.cnr;
    if (a === "open-login") openLogin();
    else if (a === "close-modal" || a === "backdrop") closeModal();
    else if (a === "demo-login") doLogin(el.dataset.uid, "");
    else if (a === "logout") { API.logout(); state.caseData = null; renderHeader(); location.hash = "#/"; toast("You have signed out."); }
    else if (a === "ack") act(API.ackNotice(cnr, el.dataset.nid), "Receipt acknowledged and recorded.");
    else if (a === "req-status") act(API.updateRequest(cnr, el.dataset.rid, el.dataset.status), "Request updated.");
    else if (a === "explain") act(API.explainOrder(cnr, el.dataset.oid), "Explanation added.");
    else if (a === "open-doc") API.openDocument(cnr, el.dataset.did).then((r) => { if (r && r.message) toast(r.message); }).catch(fail);
    else if (a === "text-size") { document.documentElement.classList.remove("text-sm", "text-lg", "text-xl"); if (el.dataset.size) document.documentElement.classList.add(el.dataset.size); }
    else if (a === "contrast") { const on = document.documentElement.classList.toggle("contrast"); el.setAttribute("aria-pressed", on); }
    else if (a === "menu") document.querySelector(".nav").classList.toggle("open");
    else if (a === "file-case") act(API.fileCase(cnr), "Case filed before the court. It is now with the Registry for scrutiny.");
    else if (a === "reset-demo") { API.resetDemo(); toast("Sample data has been reset."); route(); }
    else if (a === "alerts") toggleAlerts();
    else if (a === "wit-status") { const sel = document.getElementById("ws-" + el.dataset.wid); act(API.witnessStatus(cnr, el.dataset.wid, sel.value), "Witness status recorded."); }
    else if (a === "translate") {
      const d = state.caseData, list = el.dataset.kind === "order" ? d.orders : d.notices;
      const item = list.find((x) => x.id === el.dataset.id); const lang = document.getElementById("tr-" + el.dataset.kind + "-" + el.dataset.id).value;
      const out = document.getElementById("tro-" + el.dataset.kind + "-" + el.dataset.id);
      el.disabled = true;
      API.translate(el.dataset.kind === "order" ? item.title + ". " + item.text : item.text, lang)
        .then((r) => { out.hidden = false; out.innerHTML = '<span class="explain-lbl">Machine translation into ' + esc(r.language) + " by Amazon Translate &middot; for understanding only, not the court record</span>" + esc(r.text); })
        .catch(fail).finally(() => { el.disabled = false; });
    }
    else if (a === "ask-suggest") { const q = document.getElementById("ask-q"); if (q) q.value = el.dataset.q; askCase(el.dataset.q, false); }
    else if (a === "ai-brief") askCase("", true);
    else if (a === "audit-csv") download("audit-" + cnr + ".csv", csv([["Time (UTC)", "User", "Role", "Action"]].concat((state.auditRows || []).map((r) => [r.at, r.uid, r.role, r.action]))), "text/csv");
    else if (a === "cause-csv") { const cl = state.causeList || { rows: [] }; download("cause-list-" + cl.date + ".csv", csv([["No.", "Case", "CNR", "Parties", "Court", "Stage", "Flags"]].concat(cl.rows.map((c, i) => [i + 1, c.title, c.cnr, partiesPlain(c), c.court, c.stage + ". " + stageName(c.stage), (c.flags || []).join("; ")]))), "text/csv"); }
    else if (a === "ics-all") download("hearings.ics", icsFor((state.cases || []).filter((c) => c.nextHearing && daysUntil(c.nextHearing) >= 0)), "text/calendar");
    else if (a === "ics-case") download("hearing-" + cnr + ".ics", icsFor([state.caseData.case]), "text/calendar");
  });
  document.addEventListener("change", (ev) => {
    if (ev.target.id === "cl-date" && state.cases) { const slot = document.getElementById("cause-slot"); if (slot) slot.innerHTML = causeListPanel(state.cases, ev.target.value); }
  });
  document.addEventListener("click", (ev) => {
    const pop = document.getElementById("alerts-pop");
    if (pop && !pop.hidden && !ev.target.closest(".alerts-wrap")) pop.hidden = true;
  });
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") closeModal(); });
  document.addEventListener("submit", (ev) => {
    const form = ev.target.closest("form[data-form]");
    if (!form) return;
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(form).entries());
    const cnr = state.cnr;
    const btn = form.querySelector("[type=submit]"); if (btn) btn.disabled = true;
    const done = (p, msg) => act(p, msg).finally(() => { if (btn) btn.disabled = false; });
    switch (form.dataset.form) {
      case "login": doLogin(f.username, f.password).finally(() => { if (btn) btn.disabled = false; }); break;
      case "message": done(API.sendMessage(cnr, f.text)); break;
      case "proceeding": done(API.recordProceeding(cnr, { summary: f.summary, stage: Number(f.stage), nextHearing: f.nextHearing || null, reason: f.reason || null }), "Proceedings recorded. Parties have been notified."); break;
      case "order": done(API.issueOrder(cnr, { title: f.title, text: f.text }), "Order passed. Parties have been notified."); break;
      case "request": done(API.createRequest(cnr, { title: f.title, due: f.due }), "Request sent to the client."); break;
      case "upload": done(API.uploadDocument(cnr, form.querySelector("input[type=file]").files[0], { docType: f.docType, visibility: f.visibility || "side" }), "Document uploaded."); break;
      case "scrutiny": done(API.registryUpdate(cnr, { scrutiny: { status: f.status, defects: String(f.defects || "").split("\n"), judgeUid: f.judgeUid || "", caseNumber: f.caseNumber || "" } }), "Scrutiny result saved."); break;
      case "prepare": done(API.savePreparation(cnr, { background: { facts: f.facts, evidence: f.evidence, remedies: f.remedies, jurisdiction: f.jurisdiction, assessment: f.assessment }, courtFeePaid: !!f.courtFeePaid }), "Preparation saved."); break;
      case "new-case":
        API.createCase({ clientUid: f.clientUid, caseType: f.caseType, title: f.title, court: f.court, ourLabel: f.ourLabel, otherLabel: f.otherLabel, otherName: f.otherName, linkedCnr: f.linkedCnr || undefined })
          .then((r) => { toast("Case opened. Record your analysis and prepare the filing."); location.hash = "#/case/" + r.cnr + "/prepare"; })
          .catch(fail).finally(() => { if (btn) btn.disabled = false; });
        break;
      case "service": done(API.registryUpdate(cnr, { service: { status: f.status, note: f.note } }), "Service status saved."); break;
      case "announcement": done(API.postAnnouncement({ title: f.title, body: f.body, category: f.category }), "Announcement published."); break;
      case "issues": done(API.frameIssues(cnr, String(f.issues || "").split("\n")), "Issues recorded. Parties have been notified."); break;
      case "witness": done(API.addWitness(cnr, { name: f.name, kind: f.kind }), "Witness added to the list."); break;
      case "judgment": done(API.recordJudgment(cnr, { outcome: f.outcome, text: f.text, decree: !!f.decree, decreeText: f.decreeText }), "Judgment delivered. Parties have been notified."); break;
      case "appeal": done(API.recordAppeal(cnr, { court: f.court, filedOn: f.filedOn, reference: f.reference }), "Appeal recorded."); break;
      case "member": done(API.addMember(cnr, { uid: f.uid, side: f.side }), "Linked to the case."); break;
      case "legal-aid": done(API.requestLegalAid(cnr, f.reason), "Legal-aid request sent to the Registry."); break;
      case "la-decide": done(API.decideLegalAid(form.dataset.rid, { status: f.status, advocateUid: f.advocateUid }), "Decision recorded and the litigant notified."); break;
      case "user":
        API.createUser({ uid: f.uid, name: f.name, role: f.role, email: f.email })
          .then((r) => { form.reset(); document.getElementById("user-out").innerHTML = '<div class="banner info" style="margin:12px 0 0">' + icon("check") + "<div>Account <b>" + esc(r.uid) + "</b> created as " + esc(r.role) + "." + (r.temporaryPassword ? " Temporary password: <code>" + esc(r.temporaryPassword) + "</code>. Share it privately; it is shown only once." : "") + "<br><span class='s'>" + esc(r.note) + "</span></div></div>"; loadUsers(); })
          .catch(fail).finally(() => { if (btn) btn.disabled = false; });
        break;
      case "ask": askCase(f.question, false); if (btn) btn.disabled = false; break;
      case "cnr-lookup": window.history.replaceState(null, "", "#/status/" + String(f.cnr).trim().toUpperCase()); lookupCnr(f.cnr); if (btn) btn.disabled = false; break;
      case "newpass":
        if (f.p1 !== f.p2) { openNewPassword(state.challenge, "The two passwords do not match."); break; }
        API.completeNewPassword(state.challenge.username, f.p1, state.challenge.session)
          .then(() => { state.challenge = null; closeModal(); renderHeader(); pollAlerts(); location.hash = "#/dashboard"; toast("Password set. You are signed in."); })
          .catch((e) => openNewPassword(state.challenge, e.message));
        break;
      default: if (btn) btn.disabled = false;
    }
  });

  /* ------------------------------------------------------------ router */
  function route() {
    const parts = (location.hash.replace(/^#\/?/, "") || "").split("/");
    state.route = parts.join("/");
    document.querySelector(".nav").classList.remove("open");
    renderHeader();
    if (parts[0] !== "case") { state.cnr = null; state.caseData = null; }
    const keepScroll = parts[0] === "case" && state.caseData && state.caseData.case.cnr === parts[1];
    if (parts[0] === "stages") viewStages(parts[1]);
    else if (parts[0] === "announcements") viewAnnouncements();
    else if (parts[0] === "about") viewAbout();
    else if (parts[0] === "dashboard") viewDashboard();
    else if (parts[0] === "new-case") viewNewCase(parts[1]);
    else if (parts[0] === "status") viewStatus(parts[1]);
    else if (parts[0] === "case" && parts[1]) viewCase(parts[1], parts[2]);
    else if (parts[0] === "login") { viewHome(); openLogin(); }
    else viewHome();
    if (!keepScroll && parts[0] !== "stages") window.scrollTo(0, 0);
  }
  document.getElementById("brand-slot").innerHTML = C.seal("", false);
  document.getElementById("footer-seal").innerHTML = C.seal("", true);
  window.addEventListener("hashchange", route);
  route();
  pollAlerts();
  setInterval(pollAlerts, 60000);
})();
