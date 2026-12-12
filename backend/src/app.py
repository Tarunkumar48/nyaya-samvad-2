"""Nyaya Samvad API - one Lambda function behind an API Gateway HTTP API (payload v2).

Access model (enforced on every request):
  * Judge      - assigned cases only; official record (orders, proceedings, notices, filed
                 documents, audit). Never sees advocate-client messages or private documents.
  * Advocate   - own cases; official record + the confidential channel with own client (same side).
  * Litigant   - own cases; official record + the confidential channel with own advocate.
  * Registry   - all cases; official record, scrutiny, service of summons, announcements, audit.
                 Never sees advocate-client messages or private documents.
Three channels are kept apart: official court record, confidential advocate-client, public notices.
"""
import json
import os
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import boto3
from boto3.dynamodb.conditions import Key

JUDGE, ADVOCATE, LITIGANT, REGISTRY = "Judge", "Advocate", "Litigant", "Registry"
ROLES = (JUDGE, ADVOCATE, LITIGANT, REGISTRY)
STAGE_COUNT = 18
ADJOURN_REASONS = (
    "Non-service of summons", "Adjournment sought by party", "Witness absence",
    "Incomplete documents", "Multiple parties", "Complex legal issues", "Other",
)

_clients = {}


def _client(name):
    if name not in _clients:
        _clients[name] = boto3.client(name) if name != "dynamodb" else boto3.resource("dynamodb")
    return _clients[name]


def table():
    return _client("dynamodb").Table(os.environ["TABLE_NAME"])


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status, self.message = status, message


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _json_default(value):
    if isinstance(value, Decimal):
        return int(value) if value == int(value) else float(value)
    raise TypeError(f"Not serialisable: {type(value)}")


def respond(status, body):
    return {
        "statusCode": status,
        "headers": {"Content-Type": "application/json", "Cache-Control": "no-store"},
        "body": json.dumps(body, default=_json_default),
    }


# ---------------------------------------------------------------- identity & access

def identity(event):
    claims = event.get("requestContext", {}).get("authorizer", {}).get("jwt", {}).get("claims", {})
    groups = claims.get("cognito:groups", "")
    names = groups if isinstance(groups, list) else [g for g in re.split(r"[\[\],\s]+", str(groups)) if g]
    role = next((r for r in ROLES if r in names), None)
    uid = claims.get("cognito:username") or claims.get("username")
    if not uid or not role:
        raise ApiError(403, "Your account has no role assigned. Contact the Registry.")
    return {"uid": uid, "role": role, "name": claims.get("name") or uid}


def get_meta(cnr):
    item = table().get_item(Key={"pk": f"CASE#{cnr}", "sk": "META"}).get("Item")
    if not item:
        raise ApiError(404, "Case not found.")
    return item


def member_of(meta, ident):
    return next((m for m in meta.get("members", []) if m["uid"] == ident["uid"]), None)


def access(meta, ident):
    """Return the caller's view of a case, or raise 403."""
    if ident["role"] == REGISTRY:
        if not meta.get("filed", True):
            raise ApiError(404, "Case not found.")
        return {"side": None, "record": True, "private": False}
    m = member_of(meta, ident)
    if not m:
        raise ApiError(403, "You are not a party to this case.")
    private = ident["role"] in (ADVOCATE, LITIGANT)
    return {"side": m.get("side"), "record": True, "private": private}


def audit(cnr, ident, action):
    table().put_item(Item={
        "pk": f"CASE#{cnr}", "sk": f"AUDIT#{now_iso()}#{uuid.uuid4().hex[:6]}",
        "uid": ident["uid"], "role": ident["role"], "action": action, "at": now_iso(),
    })


def case_items(cnr):
    items, kwargs = [], {"KeyConditionExpression": Key("pk").eq(f"CASE#{cnr}")}
    while True:
        page = table().query(**kwargs)
        items += page["Items"]
        if "LastEvaluatedKey" not in page:
            return items
        kwargs["ExclusiveStartKey"] = page["LastEvaluatedKey"]


def strip(item):
    return {k: v for k, v in item.items() if k not in ("pk", "sk")}


def body_of(event):
    raw = event.get("body") or "{}"
    if event.get("isBase64Encoded"):
        import base64
        raw = base64.b64decode(raw).decode()
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        raise ApiError(400, "Request body must be JSON.")
    if not isinstance(data, dict):
        raise ApiError(400, "Request body must be a JSON object.")
    return data


def text_field(data, key, limit=4000, required=True):
    value = str(data.get(key, "")).strip()
    if required and not value:
        raise ApiError(400, f"'{key}' is required.")
    if len(value) > limit:
        raise ApiError(400, f"'{key}' is too long (max {limit} characters).")
    return value


def date_field(data, key, required=False):
    value = str(data.get(key) or "").strip()
    if not value:
        if required:
            raise ApiError(400, f"'{key}' is required.")
        return None
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise ApiError(400, f"'{key}' must be a date in YYYY-MM-DD format.")
    return value


def require_role(ident, *roles):
    if ident["role"] not in roles:
        raise ApiError(403, "This action is not available for your role.")


# ---------------------------------------------------------------- derived information

def delay_flags(meta, requests):
    """Flags based on the common reasons for delay in court cases."""
    flags = []
    service = meta.get("service", {})
    if meta.get("stage", 0) >= 6 and service.get("status") not in ("Served", "Not applicable"):
        flags.append("Non-service of summons")
    if meta.get("scrutiny", {}).get("status") == "Defects noted":
        flags.append("Filing defects pending")
    if int(meta.get("adjournments", 0)) >= 2:
        flags.append(f"Repeated adjournments ({int(meta['adjournments'])})")
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    if any(r.get("status") == "Requested" and r.get("due") and r["due"] < today for r in requests):
        flags.append("Incomplete documents")
    if meta.get("lastReason") == "Witness absence":
        flags.append("Witness absence")
    return flags


def case_view(meta, items, ident, view):
    side = view["side"]
    by_prefix = lambda p: [strip(i) for i in items if i["sk"].startswith(p)]
    requests = [r for r in by_prefix("REQ#") if view["private"] and r.get("side") == side]
    documents = [d for d in by_prefix("DOC#")
                 if d.get("visibility") == "record" or (view["private"] and d.get("side") == side)]
    notices = by_prefix("NOTICE#")
    for n in notices:
        n["myAck"] = (n.get("acks") or {}).get(ident["uid"])
    out = {
        "case": strip(meta),
        "events": sorted(by_prefix("EVENT#"), key=lambda e: e["at"]),
        "orders": sorted(by_prefix("ORDER#"), key=lambda o: o["at"], reverse=True),
        "notices": sorted(notices, key=lambda n: n["at"], reverse=True),
        "documents": sorted(documents, key=lambda d: d["at"], reverse=True),
        "requests": sorted(requests, key=lambda r: r.get("due") or ""),
        "messages": [],
        "flags": delay_flags(meta, requests),
        "permissions": {
            "message": view["private"],
            "request": ident["role"] == ADVOCATE,
            "respondRequest": ident["role"] == LITIGANT,
            "upload": ident["role"] in (ADVOCATE, LITIGANT),
            "record": ident["role"] == JUDGE,
            "registry": ident["role"] == REGISTRY,
            "audit": ident["role"] in (JUDGE, REGISTRY),
            "explain": bool(os.environ.get("BEDROCK_MODEL_ID")),
        },
        "mySide": side,
    }
    out["case"].setdefault("filed", True)
    filed = meta.get("filed", True)
    outcome = meta.get("outcome")
    out["witnesses"] = sorted(by_prefix("WIT#"), key=lambda w: (w.get("side", ""), w.get("at", "")))
    out["permissions"].update({
        "file": ident["role"] == ADVOCATE and not filed,
        "issues": ident["role"] == JUDGE and filed,
        "witnessAdd": ident["role"] == ADVOCATE and filed,
        "witnessStatus": ident["role"] == JUDGE,
        "judgment": ident["role"] == JUDGE and filed and not outcome,
        "appeal": ident["role"] == ADVOCATE and bool(outcome) and not meta.get("appeal"),
        "execution": ident["role"] == ADVOCATE and bool(outcome and outcome.get("decree")) and not meta.get("execution"),
        "legalAid": ident["role"] == LITIGANT,
        "members": ident["role"] == REGISTRY,
        "ask": bool(os.environ.get("BEDROCK_MODEL_ID")) and ident["role"] in (JUDGE, ADVOCATE, LITIGANT),
        "translate": os.environ.get("TRANSLATE_ENABLED") == "true",
    })
    out["legalAid"] = [strip(i) for i in items if i["sk"].startswith("LA#") and view["private"] and i.get("side") == side]
    if view["private"]:
        prep = next((strip(i) for i in items if i["sk"] == f"PREP#{side}"), None)
        out["preparation"] = prep
        out["readiness"] = readiness(prep, [d for d in by_prefix("DOC#") if d.get("side") == side])
        out["messages"] = sorted([m for m in by_prefix("MSG#") if m.get("side") == side], key=lambda m: m["at"])
    return out


def summary(meta, items, ident):
    view = access(meta, ident)
    full = case_view(meta, items, ident, view)
    return {
        **full["case"],
        "pendingRequests": sum(1 for r in full["requests"] if r.get("status") == "Requested"),
        "submittedRequests": sum(1 for r in full["requests"] if r.get("status") == "Submitted"),
        "unackedNotices": sum(1 for n in full["notices"] if not n.get("myAck")
                              and ident["role"] in (ADVOCATE, LITIGANT)),
        "partiesUnacked": sum(1 for n in full["notices"]
                              for m in meta.get("members", [])
                              if m["role"] in (ADVOCATE, LITIGANT) and m["uid"] not in (n.get("acks") or {})),
        "flags": full["flags"],
        "mySide": view["side"],
    }


# ---------------------------------------------------------------- case preparation and filing
BACKGROUND_FIELDS = ("facts", "evidence", "remedies", "jurisdiction", "assessment")
FILING_DOCS = (("Main pleading (plaint or petition)", ("Plaint", "Petition")),
               ("Affidavit", ("Affidavit",)), ("Vakalatnama", ("Vakalatnama",)))
CASE_TYPES = ("Original Suit", "Original Petition", "Miscellaneous Petition", "Execution Petition", "Appeal")


def readiness(prep, side_docs):
    """Checklist an advocate must complete before filing (Steps 1 to 3 of the procedure)."""
    background = (prep or {}).get("background") or {}
    types = {d.get("docType") for d in side_docs}
    items = [{"item": "Background analysis complete (facts, evidence, remedies, jurisdiction, assessment)",
              "done": all(str(background.get(f, "")).strip() for f in BACKGROUND_FIELDS)}]
    items += [{"item": label + " uploaded", "done": bool(types & set(kinds))} for label, kinds in FILING_DOCS]
    items.append({"item": "Court fee paid", "done": bool((prep or {}).get("courtFeePaid"))})
    return {"items": items, "ready": all(i["done"] for i in items)}


def create_case(event, ident, **_):
    """Only an advocate opens a case for a client, after consultation. The client cannot create cases."""
    require_role(ident, ADVOCATE)
    data = body_of(event)
    client = text_field(data, "clientUid", 64)
    profile = table().get_item(Key={"pk": f"USER#{client}", "sk": "PROFILE"}).get("Item")
    if not profile or profile.get("role") != LITIGANT:
        raise ApiError(400, "No litigant account with that user ID. The Registry issues client accounts.")
    case_type = text_field(data, "caseType", 60)
    if case_type not in CASE_TYPES:
        raise ApiError(400, "Unknown case type.")
    linked = str(data.get("linkedCnr") or "").strip().upper()
    if linked:
        if case_type != "Execution Petition":
            raise ApiError(400, "Only an execution petition can be linked to a decree.")
        base = get_meta(linked)
        mine = member_of(base, ident)
        if not mine or mine["role"] != ADVOCATE:
            raise ApiError(403, "You are not an advocate in the decree case.")
        if not (base.get("outcome") or {}).get("decree"):
            raise ApiError(400, "The linked case has no decree to execute.")
        if not any(m["uid"] == client and m.get("side") == mine.get("side") for m in base.get("members", [])):
            raise ApiError(400, "The client must be your party in the decree case.")
    cnr = "NS" + uuid.uuid4().hex[:14].upper()
    me = table().get_item(Key={"pk": f"USER#{ident['uid']}", "sk": "PROFILE"}).get("Item") or {}
    meta = {
        "pk": f"CASE#{cnr}", "sk": "META", "cnr": cnr, "provisional": True, "filed": False,
        "title": text_field(data, "title", 120), "caseType": case_type, "court": text_field(data, "court", 120),
        "filedOn": None, "stage": 1, "nextHearing": None, "adjournments": 0, "lastReason": "",
        "parties": [
            {"side": "P", "label": text_field(data, "ourLabel", 40), "name": profile.get("name", client)},
            {"side": "R", "label": text_field(data, "otherLabel", 40), "name": text_field(data, "otherName", 120)},
        ],
        "members": [
            {"uid": ident["uid"], "role": ADVOCATE, "side": "P", "name": me.get("name", ident["name"])},
            {"uid": client, "role": LITIGANT, "side": "P", "name": profile.get("name", client)},
        ],
        "scrutiny": {"status": "Not filed", "defects": []}, "service": {"status": "Not applicable", "note": ""},
        "openedBy": ident["uid"], "openedAt": now_iso(),
    }
    if linked:
        meta["linkedCnr"] = linked
    table().put_item(Item=meta)
    for m in meta["members"]:
        table().put_item(Item={"pk": f"USER#{m['uid']}", "sk": f"CASE#{cnr}", "side": "P", "role": m["role"]})
    table().put_item(Item={"pk": f"CASE#{cnr}", "sk": "PREP#P", "side": "P", "background": {}, "courtFeePaid": False,
                           "updatedAt": now_iso()})
    add_event(cnr, ident, "Case opened by the advocate after consultation with the client.", 1)
    audit(cnr, ident, "Opened case for preparation")
    return 201, {"cnr": cnr}


def save_preparation(event, ident, cnr, **_):
    require_role(ident, ADVOCATE)
    meta = get_meta(cnr)
    view = access(meta, ident)
    if meta.get("filed", True):
        raise ApiError(400, "The case has already been filed.")
    data = body_of(event)
    background = {f: text_field(data.get("background") or {}, f, 4000, required=False) for f in BACKGROUND_FIELDS}
    table().put_item(Item={"pk": f"CASE#{cnr}", "sk": f"PREP#{view['side']}", "side": view["side"],
                           "background": background, "courtFeePaid": bool(data.get("courtFeePaid")),
                           "updatedAt": now_iso(), "by": ident["uid"]})
    if all(background.values()) and int(meta.get("stage", 1)) < 2:
        update_meta(cnr, stage=2)
        add_event(cnr, ident, "Background analysis completed. Pleadings being drafted.", 2)
    audit(cnr, ident, "Saved case preparation")
    return 200, {"ok": True}


def file_case(event, ident, cnr, **_):
    """Advocate files the prepared case before the court; it then goes to Registry scrutiny."""
    require_role(ident, ADVOCATE)
    meta = get_meta(cnr)
    view = access(meta, ident)
    if meta.get("filed", True):
        raise ApiError(400, "The case has already been filed.")
    items = case_items(cnr)
    prep = next((i for i in items if i["sk"] == f"PREP#{view['side']}"), None)
    docs = [i for i in items if i["sk"].startswith("DOC#") and i.get("side") == view["side"]]
    check = readiness(prep, docs)
    if not check["ready"]:
        missing = "; ".join(i["item"] for i in check["items"] if not i["done"])
        raise ApiError(400, "The case is not ready for filing. Pending: " + missing + ".")
    filing_types = {t for _, kinds in FILING_DOCS for t in kinds}
    for d in docs:
        if d.get("docType") in filing_types:
            table().update_item(Key={"pk": d["pk"], "sk": d["sk"]}, UpdateExpression="SET visibility = :v",
                                ExpressionAttributeValues={":v": "record"})
    today = now_iso()[:10]
    start = 17 if meta.get("caseType") == "Execution Petition" else 3
    update_meta(cnr, filed=True, filedOn=today, stage=start, scrutiny={"status": "Pending", "defects": []})
    table().put_item(Item={"pk": "CASEINDEX", "sk": cnr, "title": meta["title"], "stage": start, "nextHearing": None})
    if meta.get("linkedCnr"):
        update_meta(meta["linkedCnr"], stage=17, execution={"cnr": cnr, "filedOn": today})
        add_event(meta["linkedCnr"], ident, f"Execution petition filed ({cnr}) to enforce the decree.", 17)
    add_event(cnr, ident, "Case filed before the court with pleading, affidavit, vakalatnama and court fee. "
                          "Awaiting Registry scrutiny.", 3)
    add_notice(cnr, ident, f"Case filed before the court on {today} by the advocate. Awaiting Registry scrutiny.")
    audit(cnr, ident, "Filed case before the court")
    return 200, {"ok": True}


# ---------------------------------------------------------------- handlers

def public_announcements(event, ident, **_):
    items = table().query(KeyConditionExpression=Key("pk").eq("ANN"), ScanIndexForward=False, Limit=30)["Items"]
    return 200, {"announcements": [strip(i) for i in items]}


def me(event, ident, **_):
    profile = table().get_item(Key={"pk": f"USER#{ident['uid']}", "sk": "PROFILE"}).get("Item") or {}
    return 200, {"uid": ident["uid"], "role": ident["role"], "name": profile.get("name", ident["name"])}


def list_cases(event, ident, **_):
    if ident["role"] == REGISTRY:
        cnrs = [i["sk"] for i in table().query(KeyConditionExpression=Key("pk").eq("CASEINDEX"))["Items"]]
    else:
        links = table().query(KeyConditionExpression=Key("pk").eq(f"USER#{ident['uid']}") & Key("sk").begins_with("CASE#"))
        cnrs = [i["sk"].split("#", 1)[1] for i in links["Items"]]
    cases = []
    for cnr in cnrs:
        items = case_items(cnr)
        meta = next((i for i in items if i["sk"] == "META"), None)
        if meta:
            cases.append(summary(meta, items, ident))
    cases.sort(key=lambda c: c.get("nextHearing") or "9999")
    return 200, {"cases": cases}


def get_case(event, ident, cnr, **_):
    meta = get_meta(cnr)
    view = access(meta, ident)
    audit(cnr, ident, "Viewed case")
    return 200, case_view(meta, case_items(cnr), ident, view)


def send_message(event, ident, cnr, **_):
    meta = get_meta(cnr)
    view = access(meta, ident)
    if not view["private"]:
        raise ApiError(403, "The advocate-client channel is confidential to the advocate and the client.")
    text = text_field(body_of(event), "text", 2000)
    item = {"pk": f"CASE#{cnr}", "sk": f"MSG#{now_iso()}#{uuid.uuid4().hex[:6]}", "side": view["side"],
            "from": ident["uid"], "fromName": ident["name"], "role": ident["role"], "text": text, "at": now_iso()}
    table().put_item(Item=item)
    return 201, strip(item)


def add_event(cnr, ident, text, stage, reason=None):
    item = {"pk": f"CASE#{cnr}", "sk": f"EVENT#{now_iso()}#{uuid.uuid4().hex[:6]}", "text": text,
            "stage": stage, "by": ident["uid"], "at": now_iso()}
    if reason:
        item["reason"] = reason
    table().put_item(Item=item)


def add_notice(cnr, ident, text):
    nid = uuid.uuid4().hex[:10]
    table().put_item(Item={"pk": f"CASE#{cnr}", "sk": f"NOTICE#{nid}", "id": nid, "text": text,
                           "by": ident["uid"], "at": now_iso(), "acks": {}})
    try:
        meta = get_meta(cnr)
        parties = [m["uid"] for m in meta.get("members", []) if m["role"] in (ADVOCATE, LITIGANT)]
        notify(parties, f"Official notice in {meta.get('title', cnr)}", text, f"#/case/{cnr}/orders")
    except Exception as err:  # noqa: BLE001 - alerts must never block the court record
        print(f"notify failed: {err!r}")
    return nid


# ---------------------------------------------------------------- alerts and e-mail
def alert(uid, text, link=""):
    table().put_item(Item={"pk": f"USER#{uid}", "sk": f"ALERT#{now_iso()}#{uuid.uuid4().hex[:6]}",
                           "text": text, "link": link, "at": now_iso()})


def notify(uids, subject, text, link=""):
    """In-app alert for each user, plus an e-mail through Amazon SES when configured."""
    sender = os.environ.get("SES_SENDER")
    for uid in dict.fromkeys(uids):
        alert(uid, f"{subject}: {text}", link)
        if not sender:
            continue
        profile = table().get_item(Key={"pk": f"USER#{uid}", "sk": "PROFILE"}).get("Item") or {}
        if profile.get("email"):
            try:
                _client("ses").send_email(
                    Source=sender, Destination={"ToAddresses": [profile["email"]]},
                    Message={"Subject": {"Data": f"Nyaya Samvad: {subject}"[:200]},
                             "Body": {"Text": {"Data": f"{text}\n\nSign in to Nyaya Samvad for details."}}})
            except Exception as err:  # noqa: BLE001
                print(f"SES send failed for {uid}: {err!r}")


def update_meta(cnr, **fields):
    names = {f"#{k}": k for k in fields}
    values = {f":{k}": v for k, v in fields.items()}
    expr = "SET " + ", ".join(f"#{k} = :{k}" for k in fields)
    table().update_item(Key={"pk": f"CASE#{cnr}", "sk": "META"}, UpdateExpression=expr,
                        ExpressionAttributeNames=names, ExpressionAttributeValues=values)
    if {"stage", "nextHearing", "title"} & set(fields):
        index = {k: v for k, v in fields.items() if k in ("stage", "nextHearing", "title")}
        try:  # only filed cases have an index entry; never create one for a draft
            table().update_item(Key={"pk": "CASEINDEX", "sk": cnr},
                                UpdateExpression="SET " + ", ".join(f"#{k} = :{k}" for k in index),
                                ConditionExpression="attribute_exists(sk)",
                                ExpressionAttributeNames={f"#{k}": k for k in index},
                                ExpressionAttributeValues={f":{k}": v for k, v in index.items()})
        except _client("dynamodb").meta.client.exceptions.ConditionalCheckFailedException:
            pass


def record_proceeding(event, ident, cnr, **_):
    require_role(ident, JUDGE)
    meta = get_meta(cnr)
    access(meta, ident)
    data = body_of(event)
    summary_text = text_field(data, "summary", 2000)
    stage = int(data.get("stage") or meta.get("stage", 1))
    if not 1 <= stage <= STAGE_COUNT:
        raise ApiError(400, "Stage must be between 1 and 18.")
    next_date = date_field(data, "nextHearing")
    reason = str(data.get("reason") or "").strip() or None
    if reason and reason not in ADJOURN_REASONS:
        raise ApiError(400, "Unknown adjournment reason.")
    fields = {"stage": stage, "nextHearing": next_date, "lastReason": reason or ""}
    if reason:
        fields["adjournments"] = int(meta.get("adjournments", 0)) + 1
    update_meta(cnr, **fields)
    add_event(cnr, ident, summary_text, stage, reason)
    if next_date:
        add_notice(cnr, ident, f"Next date of hearing fixed on {next_date}. {summary_text}")
    audit(cnr, ident, "Recorded proceedings")
    return 201, {"ok": True}


def issue_order(event, ident, cnr, **_):
    require_role(ident, JUDGE)
    meta = get_meta(cnr)
    access(meta, ident)
    data = body_of(event)
    oid = uuid.uuid4().hex[:10]
    item = {"pk": f"CASE#{cnr}", "sk": f"ORDER#{oid}", "id": oid, "title": text_field(data, "title", 200),
            "text": text_field(data, "text", 8000), "by": ident["uid"], "at": now_iso(), "explanation": ""}
    table().put_item(Item=item)
    add_event(cnr, ident, f"Order passed: {item['title']}.", int(meta.get("stage", 1)))
    add_notice(cnr, ident, f"Order dated {item['at'][:10]} uploaded: {item['title']}.")
    audit(cnr, ident, "Issued order")
    return 201, strip(item)


def explain_order(event, ident, cnr, oid, **_):
    model = os.environ.get("BEDROCK_MODEL_ID")
    if not model:
        raise ApiError(501, "Plain-language explanation is not enabled on this deployment.")
    meta = get_meta(cnr)
    access(meta, ident)
    order = table().get_item(Key={"pk": f"CASE#{cnr}", "sk": f"ORDER#{oid}"}).get("Item")
    if not order:
        raise ApiError(404, "Order not found.")
    system = ("You explain Indian court orders to litigants in plain, formal English. Use only the order text. "
              "Do not add facts, predict outcomes or give legal advice. In at most 120 words, state what the "
              "Court decided or directed, what each party must do, and any date. End with: "
              "'For advice, consult your advocate.'")
    result = _client("bedrock-runtime").converse(
        modelId=model, system=[{"text": system}],
        messages=[{"role": "user", "content": [{"text": order["text"]}]}],
        inferenceConfig={"maxTokens": 400, "temperature": 0},
    )
    text = result["output"]["message"]["content"][0]["text"].strip()
    table().update_item(Key={"pk": f"CASE#{cnr}", "sk": f"ORDER#{oid}"},
                        UpdateExpression="SET explanation = :e, explanationBy = :b",
                        ExpressionAttributeValues={":e": text, ":b": "AI-assisted (Amazon Bedrock)"})
    audit(cnr, ident, "Generated plain-language explanation")
    return 200, {"explanation": text, "explanationBy": "AI-assisted (Amazon Bedrock)"}


def create_request(event, ident, cnr, **_):
    require_role(ident, ADVOCATE)
    meta = get_meta(cnr)
    view = access(meta, ident)
    data = body_of(event)
    rid = uuid.uuid4().hex[:10]
    item = {"pk": f"CASE#{cnr}", "sk": f"REQ#{rid}", "id": rid, "side": view["side"],
            "title": text_field(data, "title", 300), "due": date_field(data, "due", True),
            "status": "Requested", "by": ident["uid"], "at": now_iso()}
    table().put_item(Item=item)
    return 201, strip(item)


def update_request(event, ident, cnr, rid, **_):
    meta = get_meta(cnr)
    view = access(meta, ident)
    key = {"pk": f"CASE#{cnr}", "sk": f"REQ#{rid}"}
    req = table().get_item(Key=key).get("Item")
    if not req or not view["private"] or req.get("side") != view["side"]:
        raise ApiError(404, "Request not found.")
    status = str(body_of(event).get("status", ""))
    allowed = {LITIGANT: ("Submitted",), ADVOCATE: ("Verified", "Requested")}
    if status not in allowed.get(ident["role"], ()):
        raise ApiError(400, "That status change is not allowed for your role.")
    table().update_item(Key=key, UpdateExpression="SET #s = :s, updatedAt = :t",
                        ExpressionAttributeNames={"#s": "status"},
                        ExpressionAttributeValues={":s": status, ":t": now_iso()})
    return 200, {"ok": True, "status": status}


def create_document(event, ident, cnr, **_):
    require_role(ident, ADVOCATE, LITIGANT)
    meta = get_meta(cnr)
    view = access(meta, ident)
    data = body_of(event)
    name = text_field(data, "name", 200)
    filed = meta.get("filed", True)
    visibility = "record" if filed and ident["role"] == ADVOCATE and data.get("visibility") == "record" else "side"
    did = uuid.uuid4().hex[:10]
    safe = re.sub(r"[^A-Za-z0-9._ -]", "_", name)
    key = f"cases/{cnr}/{did}/{safe}"
    content_type = str(data.get("contentType") or "application/octet-stream")[:100]
    table().put_item(Item={"pk": f"CASE#{cnr}", "sk": f"DOC#{did}", "id": did, "name": name,
                           "docType": text_field(data, "docType", 100, required=False) or "Document",
                           "visibility": visibility, "side": view["side"], "by": ident["uid"],
                           "byName": ident["name"], "at": now_iso(), "s3Key": key})
    url = _client("s3").generate_presigned_url(
        "put_object", Params={"Bucket": os.environ["DOCS_BUCKET"], "Key": key, "ContentType": content_type},
        ExpiresIn=900)
    audit(cnr, ident, f"Uploaded document: {name}")
    return 201, {"id": did, "uploadUrl": url, "contentType": content_type}


def document_url(event, ident, cnr, did, **_):
    meta = get_meta(cnr)
    view = access(meta, ident)
    doc = table().get_item(Key={"pk": f"CASE#{cnr}", "sk": f"DOC#{did}"}).get("Item")
    visible = doc and (doc.get("visibility") == "record" or (view["private"] and doc.get("side") == view["side"]))
    if not visible:
        raise ApiError(404, "Document not found.")
    url = _client("s3").generate_presigned_url(
        "get_object", Params={"Bucket": os.environ["DOCS_BUCKET"], "Key": doc["s3Key"]}, ExpiresIn=300)
    audit(cnr, ident, f"Opened document: {doc['name']}")
    return 200, {"url": url}


def ack_notice(event, ident, cnr, nid, **_):
    meta = get_meta(cnr)
    access(meta, ident)
    if ident["role"] not in (ADVOCATE, LITIGANT):
        raise ApiError(403, "Only parties and their advocates acknowledge notices.")
    stamp = now_iso()
    try:
        table().update_item(Key={"pk": f"CASE#{cnr}", "sk": f"NOTICE#{nid}"},
                            UpdateExpression="SET acks.#u = :t", ConditionExpression="attribute_exists(pk)",
                            ExpressionAttributeNames={"#u": ident["uid"]}, ExpressionAttributeValues={":t": stamp})
    except _client("dynamodb").meta.client.exceptions.ConditionalCheckFailedException:
        raise ApiError(404, "Notice not found.")
    audit(cnr, ident, "Acknowledged notice")
    return 200, {"ok": True, "at": stamp}


def registry_update(event, ident, cnr, **_):
    require_role(ident, REGISTRY)
    meta = get_meta(cnr)
    access(meta, ident)  # an unfiled case does not exist for the Registry
    data = body_of(event)
    fields = {}
    if "scrutiny" in data:
        status = data["scrutiny"].get("status")
        defects = [str(d).strip()[:200] for d in data["scrutiny"].get("defects", []) if str(d).strip()]
        if status not in ("Cleared", "Defects noted"):
            raise ApiError(400, "Scrutiny status must be 'Cleared' or 'Defects noted'.")
        fields["scrutiny"] = {"status": status, "defects": defects if status == "Defects noted" else []}
        if status == "Cleared":
            stage = max(int(meta.get("stage", 0)), 5)
            fields["stage"] = stage
            fields["provisional"] = False
            number = str(data["scrutiny"].get("caseNumber") or "").strip()[:80]
            if number:
                fields["title"] = number
            judge = str(data["scrutiny"].get("judgeUid") or "").strip()
            if judge and not any(m["role"] == JUDGE for m in meta.get("members", [])):
                profile = table().get_item(Key={"pk": f"USER#{judge}", "sk": "PROFILE"}).get("Item")
                if not profile or profile.get("role") != JUDGE:
                    raise ApiError(400, "No Judge account with that user ID.")
                fields["members"] = list(meta.get("members", [])) + [
                    {"uid": judge, "role": JUDGE, "side": "C", "name": profile.get("name", judge)}]
                table().put_item(Item={"pk": f"USER#{judge}", "sk": f"CASE#{cnr}", "side": "C", "role": JUDGE})
            add_event(cnr, ident, "Registry scrutiny cleared. Case registered and listed.", stage)
        else:
            add_event(cnr, ident, "Registry scrutiny: defects noted - " + "; ".join(defects) + ".", 4)
            add_notice(cnr, ident, "Filing defects noted: " + "; ".join(defects) + ". Cure the defects to enable listing.")
    if "service" in data:
        status = data["service"].get("status")
        if status not in ("Served", "Not served", "Pending"):
            raise ApiError(400, "Service status must be 'Served', 'Not served' or 'Pending'.")
        fields["service"] = {"status": status, "note": str(data["service"].get("note", ""))[:500]}
        add_event(cnr, ident, f"Service of summons: {status}. {fields['service']['note']}".strip(),
                  int(meta.get("stage", 6)))
    if not fields:
        raise ApiError(400, "Nothing to update.")
    update_meta(cnr, **fields)
    audit(cnr, ident, "Registry update")
    return 200, {"ok": True}


def audit_log(event, ident, cnr, **_):
    require_role(ident, JUDGE, REGISTRY)
    meta = get_meta(cnr)
    access(meta, ident)
    items = table().query(KeyConditionExpression=Key("pk").eq(f"CASE#{cnr}") & Key("sk").begins_with("AUDIT#"),
                          ScanIndexForward=False, Limit=100)["Items"]
    return 200, {"audit": [strip(i) for i in items]}


def post_announcement(event, ident, **_):
    require_role(ident, REGISTRY)
    data = body_of(event)
    aid = uuid.uuid4().hex[:10]
    item = {"pk": "ANN", "sk": f"{now_iso()}#{aid}", "id": aid, "title": text_field(data, "title", 200),
            "body": text_field(data, "body", 2000), "category": text_field(data, "category", 60),
            "at": now_iso(), "by": ident["uid"]}
    table().put_item(Item=item)
    return 201, strip(item)




# ---------------------------------------------------------------- stages 7 to 18
WITNESS_STATUS = ("Listed", "Examination-in-chief done", "Cross-examination done", "Discharged", "Absent")
OUTCOMES = ("Allowed", "Dismissed", "Partly allowed")
STAGE_NAMES = ("Consultation with Advocate", "Drafting of Case", "Filing Before Court", "Scrutiny by Court Registry",
               "First Hearing", "Service of Notice / Summons", "Appearance of Opposite Party", "Filing of Reply",
               "Framing of Issues", "Evidence Stage", "Examination-in-Chief", "Cross-Examination", "Defence Evidence",
               "Final Arguments", "Judgment", "Decree or Final Order", "Execution Proceedings", "Appeal")


def side_label(meta, side):
    return next((p["label"] for p in meta.get("parties", []) if p["side"] == side), side)


def add_member(event, ident, cnr, **_):
    """Registry links a party or advocate to a case (appearance, legal-aid assignment)."""
    require_role(ident, REGISTRY)
    meta = get_meta(cnr)
    access(meta, ident)
    data = body_of(event)
    uid = text_field(data, "uid", 64)
    side = str(data.get("side") or "")
    profile = table().get_item(Key={"pk": f"USER#{uid}", "sk": "PROFILE"}).get("Item")
    if not profile or profile.get("role") not in (ADVOCATE, LITIGANT, JUDGE):
        raise ApiError(400, "No advocate, litigant or judge account with that user ID.")
    role = profile["role"]
    side = "C" if role == JUDGE else side
    if side not in ("P", "R", "C"):
        raise ApiError(400, "Side must be P (first party) or R (opposite party).")
    if any(m["uid"] == uid for m in meta.get("members", [])):
        raise ApiError(400, "That user is already linked to this case.")
    members = list(meta.get("members", [])) + [{"uid": uid, "role": role, "side": side, "name": profile.get("name", uid)}]
    fields = {"members": members}
    label = "the Court" if side == "C" else side_label(meta, side)
    if role == ADVOCATE and side == "R" and 5 <= int(meta.get("stage", 0)) < 7:
        fields["stage"] = 7
    update_meta(cnr, **fields)
    table().put_item(Item={"pk": f"USER#{uid}", "sk": f"CASE#{cnr}", "side": side, "role": role})
    verb = "entered appearance for" if role == ADVOCATE else "linked as"
    add_event(cnr, ident, f"{profile.get('name', uid)} {verb} {label}.", int(fields.get("stage", meta.get("stage", 1))))
    notify([uid], f"Linked to {meta.get('title', cnr)}", f"You were linked to this case as {role}.", f"#/case/{cnr}")
    audit(cnr, ident, f"Linked {uid} as {role}")
    return 201, {"ok": True}


def frame_issues(event, ident, cnr, **_):
    require_role(ident, JUDGE)
    meta = get_meta(cnr)
    access(meta, ident)
    issues = [str(i).strip()[:500] for i in body_of(event).get("issues", []) if str(i).strip()]
    if not issues:
        raise ApiError(400, "Enter at least one issue.")
    fields = {"issues": issues}
    if int(meta.get("stage", 0)) < 9:
        fields["stage"] = 9
    update_meta(cnr, **fields)
    add_event(cnr, ident, f"Issues framed ({len(issues)}).", int(fields.get("stage", meta.get("stage"))))
    add_notice(cnr, ident, f"The Court has framed {len(issues)} issue(s) for decision.")
    audit(cnr, ident, "Framed issues")
    return 200, {"ok": True}


def add_witness(event, ident, cnr, **_):
    require_role(ident, ADVOCATE)
    meta = get_meta(cnr)
    view = access(meta, ident)
    if not meta.get("filed", True):
        raise ApiError(400, "Witnesses are listed after the case is filed.")
    data = body_of(event)
    kind = str(data.get("kind") or "Witness")
    if kind not in ("Witness", "Expert"):
        raise ApiError(400, "Kind must be Witness or Expert.")
    wid = uuid.uuid4().hex[:10]
    item = {"pk": f"CASE#{cnr}", "sk": f"WIT#{wid}", "id": wid, "side": view["side"], "name": text_field(data, "name", 120),
            "kind": kind, "status": "Listed", "by": ident["uid"], "at": now_iso()}
    table().put_item(Item=item)
    add_event(cnr, ident, f"{kind} listed for {side_label(meta, view['side'])}: {item['name']}.", int(meta.get("stage", 1)))
    audit(cnr, ident, "Listed witness")
    return 201, strip(item)


def witness_status(event, ident, cnr, wid, **_):
    require_role(ident, JUDGE)
    meta = get_meta(cnr)
    access(meta, ident)
    status = str(body_of(event).get("status") or "")
    if status not in WITNESS_STATUS:
        raise ApiError(400, "Unknown witness status.")
    key = {"pk": f"CASE#{cnr}", "sk": f"WIT#{wid}"}
    wit = table().get_item(Key=key).get("Item")
    if not wit:
        raise ApiError(404, "Witness not found.")
    table().update_item(Key=key, UpdateExpression="SET #s = :s, updatedAt = :t",
                        ExpressionAttributeNames={"#s": "status"}, ExpressionAttributeValues={":s": status, ":t": now_iso()})
    stage = int(meta.get("stage", 10))
    if 10 <= stage <= 13:
        target = stage
        if status == "Examination-in-chief done":
            target = 13 if wit.get("side") == "R" else 11
        elif status == "Cross-examination done":
            target = 13 if wit.get("side") == "R" else 12
        if target > stage:
            update_meta(cnr, stage=target)
            stage = target
    fields = {"lastReason": "Witness absence"} if status == "Absent" else {}
    if fields:
        update_meta(cnr, **fields)
    add_event(cnr, ident, f"{wit['name']}: {status}.", stage, "Witness absence" if status == "Absent" else None)
    audit(cnr, ident, f"Witness status: {status}")
    return 200, {"ok": True, "stage": stage}


def record_judgment(event, ident, cnr, **_):
    require_role(ident, JUDGE)
    meta = get_meta(cnr)
    access(meta, ident)
    if meta.get("outcome"):
        raise ApiError(400, "Judgment has already been recorded.")
    data = body_of(event)
    result = str(data.get("outcome") or "")
    if result not in OUTCOMES:
        raise ApiError(400, "Outcome must be Allowed, Dismissed or Partly allowed.")
    text = text_field(data, "text", 8000)
    decree = bool(data.get("decree"))
    decree_text = text_field(data, "decreeText", 4000, required=decree)
    at = now_iso()
    jid, did = "J" + uuid.uuid4().hex[:9], "D" + uuid.uuid4().hex[:9]
    table().put_item(Item={"pk": f"CASE#{cnr}", "sk": f"ORDER#{jid}", "id": jid,
                           "title": f"Judgment: {result}", "text": text, "kind": "judgment", "by": ident["uid"], "at": at,
                           "explanation": ""})
    if decree:
        table().put_item(Item={"pk": f"CASE#{cnr}", "sk": f"ORDER#{did}", "id": did,
                               "title": "Decree", "text": decree_text, "kind": "decree", "by": ident["uid"], "at": at,
                               "explanation": ""})
    stage = 16 if decree else 15
    update_meta(cnr, outcome={"result": result, "decree": decree, "at": at[:10]}, stage=stage, nextHearing=None)
    add_event(cnr, ident, f"Judgment delivered: {result}." + (" Decree drawn." if decree else ""), stage)
    add_notice(cnr, ident, f"Judgment delivered on {at[:10]}: {result}." + (" A decree has been drawn." if decree else ""))
    audit(cnr, ident, "Recorded judgment")
    return 201, {"ok": True}


def record_appeal(event, ident, cnr, **_):
    require_role(ident, ADVOCATE)
    meta = get_meta(cnr)
    view = access(meta, ident)
    if not meta.get("outcome"):
        raise ApiError(400, "An appeal can be recorded only after judgment.")
    if meta.get("appeal"):
        raise ApiError(400, "An appeal is already recorded.")
    data = body_of(event)
    appeal = {"court": text_field(data, "court", 160), "reference": text_field(data, "reference", 80, required=False),
              "filedOn": date_field(data, "filedOn", True), "side": view["side"]}
    update_meta(cnr, appeal=appeal, stage=18)
    add_event(cnr, ident, f"Appeal filed by {side_label(meta, view['side'])} before {appeal['court']}.", 18)
    add_notice(cnr, ident, f"An appeal has been filed before {appeal['court']} on {appeal['filedOn']}.")
    audit(cnr, ident, "Recorded appeal")
    return 201, {"ok": True}


# ---------------------------------------------------------------- accounts (Registry)
def create_user(event, ident, **_):
    require_role(ident, REGISTRY)
    data = body_of(event)
    uid = text_field(data, "uid", 32).lower()
    if not re.fullmatch(r"[a-z][a-z0-9_]{2,31}", uid):
        raise ApiError(400, "User ID: 3 to 32 lower-case letters, digits or _, starting with a letter.")
    role = str(data.get("role") or "")
    if role not in ROLES:
        raise ApiError(400, "Unknown role.")
    name = text_field(data, "name", 120)
    email = text_field(data, "email", 160, required=False)
    if email and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise ApiError(400, "Enter a valid e-mail address.")
    if table().get_item(Key={"pk": f"USER#{uid}", "sk": "PROFILE"}).get("Item"):
        raise ApiError(400, "That user ID is already taken.")
    temp = "Ns" + secrets.token_urlsafe(9).replace("-", "x").replace("_", "y") + "7a"
    pool = os.environ.get("USER_POOL_ID")
    if pool:
        attrs = [{"Name": "name", "Value": name}]
        if email:
            attrs += [{"Name": "email", "Value": email}, {"Name": "email_verified", "Value": "true"}]
        cognito = _client("cognito-idp")
        cognito.admin_create_user(UserPoolId=pool, Username=uid, TemporaryPassword=temp, MessageAction="SUPPRESS",
                                  UserAttributes=attrs)
        cognito.admin_add_user_to_group(UserPoolId=pool, Username=uid, GroupName=role)
    profile = {"pk": f"USER#{uid}", "sk": "PROFILE", "name": name, "role": role, "createdBy": ident["uid"], "at": now_iso()}
    if email:
        profile["email"] = email
    table().put_item(Item=profile)
    table().put_item(Item={"pk": "USERINDEX", "sk": uid, "name": name, "role": role})
    return 201, {"uid": uid, "role": role, "temporaryPassword": temp,
                 "note": "Share the temporary password privately. The user must set a new password at first sign-in."}


def list_users(event, ident, **_):
    require_role(ident, REGISTRY)
    role = (event.get("queryStringParameters") or {}).get("role")
    items = table().query(KeyConditionExpression=Key("pk").eq("USERINDEX"))["Items"]
    users = [{"uid": i["sk"], "name": i.get("name"), "role": i.get("role")} for i in items if not role or i.get("role") == role]
    return 200, {"users": users}


# ---------------------------------------------------------------- legal aid
def request_legal_aid(event, ident, cnr, **_):
    require_role(ident, LITIGANT)
    meta = get_meta(cnr)
    view = access(meta, ident)
    rid = uuid.uuid4().hex[:10]
    item = {"id": rid, "cnr": cnr, "title": meta.get("title", cnr), "uid": ident["uid"], "name": ident["name"],
            "side": view["side"], "reason": text_field(body_of(event), "reason", 1000), "status": "Pending", "at": now_iso()}
    table().put_item(Item={"pk": "LEGALAID", "sk": rid, **item})
    table().put_item(Item={"pk": f"CASE#{cnr}", "sk": f"LA#{rid}", **item})
    audit(cnr, ident, "Requested legal aid")
    return 201, item


def list_legal_aid(event, ident, **_):
    require_role(ident, REGISTRY)
    items = table().query(KeyConditionExpression=Key("pk").eq("LEGALAID"))["Items"]
    return 200, {"requests": sorted([strip(i) for i in items], key=lambda r: r["at"], reverse=True)}


def decide_legal_aid(event, ident, rid, **_):
    require_role(ident, REGISTRY)
    req = table().get_item(Key={"pk": "LEGALAID", "sk": rid}).get("Item")
    if not req:
        raise ApiError(404, "Request not found.")
    data = body_of(event)
    status = str(data.get("status") or "")
    if status not in ("Assigned", "Not eligible"):
        raise ApiError(400, "Status must be Assigned or Not eligible.")
    fields = {"status": status, "note": text_field(data, "note", 500, required=False), "decidedAt": now_iso()}
    if status == "Assigned":
        adv = text_field(data, "advocateUid", 64)
        profile = table().get_item(Key={"pk": f"USER#{adv}", "sk": "PROFILE"}).get("Item")
        if not profile or profile.get("role") != ADVOCATE:
            raise ApiError(400, "No advocate account with that user ID.")
        meta = get_meta(req["cnr"])
        if not any(m["uid"] == adv for m in meta.get("members", [])):
            members = list(meta.get("members", [])) + [{"uid": adv, "role": ADVOCATE, "side": req["side"],
                                                        "name": profile.get("name", adv)}]
            update_meta(req["cnr"], members=members)
            table().put_item(Item={"pk": f"USER#{adv}", "sk": f"CASE#{req['cnr']}", "side": req["side"], "role": ADVOCATE})
            add_event(req["cnr"], ident, f"Legal-aid advocate {profile.get('name', adv)} assigned to {side_label(meta, req['side'])}.",
                      int(meta.get("stage", 1)))
        fields["advocateUid"] = adv
        fields["advocateName"] = profile.get("name", adv)
        notify([adv], "Legal-aid assignment", f"You have been assigned in {req['title']}.", f"#/case/{req['cnr']}")
    notify([req["uid"]], "Legal-aid request", f"Your request in {req['title']} is: {status}.", f"#/case/{req['cnr']}")
    expr = "SET " + ", ".join(f"#{k} = :{k}" for k in fields)
    names, values = {f"#{k}": k for k in fields}, {f":{k}": v for k, v in fields.items()}
    for key in ({"pk": "LEGALAID", "sk": rid}, {"pk": f"CASE#{req['cnr']}", "sk": f"LA#{rid}"}):
        table().update_item(Key=key, UpdateExpression=expr, ExpressionAttributeNames=names, ExpressionAttributeValues=values)
    return 200, {"ok": True}


# ---------------------------------------------------------------- alerts
def list_alerts(event, ident, **_):
    items = table().query(KeyConditionExpression=Key("pk").eq(f"USER#{ident['uid']}") & Key("sk").begins_with("ALERT#"),
                          ScanIndexForward=False, Limit=30)["Items"]
    seen = (table().get_item(Key={"pk": f"USER#{ident['uid']}", "sk": "ALERTSEEN"}).get("Item") or {}).get("at", "")
    alerts = [{"text": i["text"], "link": i.get("link", ""), "at": i["at"], "unread": i["at"] > seen} for i in items]
    return 200, {"alerts": alerts, "unread": sum(1 for a in alerts if a["unread"])}


def read_alerts(event, ident, **_):
    table().put_item(Item={"pk": f"USER#{ident['uid']}", "sk": "ALERTSEEN", "at": now_iso()})
    return 200, {"ok": True}


# ---------------------------------------------------------------- public case status (no party names)
def public_case(event, ident, cnr, **_):
    meta = table().get_item(Key={"pk": f"CASE#{cnr}", "sk": "META"}).get("Item")
    if not meta or not meta.get("filed", True):
        raise ApiError(404, "No filed case with that CNR number.")
    stage = int(meta.get("stage", 1))
    return 200, {"cnr": cnr, "title": meta.get("title"), "caseType": meta.get("caseType"), "court": meta.get("court"),
                 "filedOn": meta.get("filedOn"), "stage": stage, "stageName": STAGE_NAMES[stage - 1],
                 "nextHearing": meta.get("nextHearing"), "outcome": (meta.get("outcome") or {}).get("result")}


# ---------------------------------------------------------------- Amazon Translate
LANGUAGES = {"hi": "Hindi", "kn": "Kannada", "ta": "Tamil", "te": "Telugu", "mr": "Marathi", "bn": "Bengali",
             "ml": "Malayalam", "gu": "Gujarati"}


def translate(event, ident, **_):
    if os.environ.get("TRANSLATE_ENABLED") != "true":
        raise ApiError(501, "Translation is not enabled on this deployment.")
    data = body_of(event)
    target = str(data.get("target") or "")
    if target not in LANGUAGES:
        raise ApiError(400, "Unsupported language.")
    text = text_field(data, "text", 5000)
    result = _client("translate").translate_text(Text=text, SourceLanguageCode="en", TargetLanguageCode=target)
    return 200, {"text": result["TranslatedText"], "language": LANGUAGES[target]}


# ---------------------------------------------------------------- Amazon Bedrock assistant (respects access)
def record_context(view_data):
    c = view_data["case"]
    lines = [f"Case: {c.get('title')} ({c.get('caseType')}), {c.get('court')}",
             "Parties: " + "; ".join(f"{p['label']}: {p['name']}" for p in c.get("parties", [])),
             f"Present stage: {c.get('stage')} of 18 - {STAGE_NAMES[int(c.get('stage', 1)) - 1]}",
             f"Next date of hearing: {c.get('nextHearing') or 'not fixed'}"]
    if c.get("issues"):
        lines.append("Issues framed: " + " | ".join(c["issues"]))
    if c.get("outcome"):
        lines.append(f"Judgment: {c['outcome'].get('result')} on {c['outcome'].get('at')}")
    lines += [f"[{e['at'][:10]}] Event: {e['text']}" for e in view_data["events"]]
    lines += [f"[{o['at'][:10]}] Order '{o['title']}': {o['text']}" for o in view_data["orders"]]
    lines += [f"[{n['at'][:10]}] Notice: {n['text']}" for n in view_data["notices"]]
    lines += [f"Witness ({w['kind']}, side {w['side']}): {w['name']} - {w['status']}" for w in view_data["witnesses"]]
    lines += [f"Document requested from client: {r['title']} (due {r['due']}, {r['status']})" for r in view_data["requests"]]
    return "\n".join(lines)[:12000]


def ask_case(event, ident, cnr, **_):
    model = os.environ.get("BEDROCK_MODEL_ID")
    if not model:
        raise ApiError(501, "The case assistant uses Amazon Bedrock and is not enabled on this deployment.")
    require_role(ident, JUDGE, ADVOCATE, LITIGANT)
    meta = get_meta(cnr)
    view = access(meta, ident)
    data = body_of(event)
    if data.get("mode") == "brief":
        require_role(ident, JUDGE)
        question = ("Give a neutral case brief for the presiding officer: parties, procedural history with dates, "
                    "issues, evidence status, pending matters and the next procedural step.")
    else:
        question = text_field(data, "question", 500)
    context = record_context(case_view(meta, case_items(cnr), ident, view))
    system = ("You assist people involved in an Indian court case. Answer ONLY from the CASE RECORD provided. "
              "If the answer is not in the record, say so and suggest asking the advocate or the Registry. "
              "Never give legal advice, never predict the outcome, never invent facts. Mention dates from the record. "
              "Use plain, formal English, at most 160 words.")
    result = _client("bedrock-runtime").converse(
        modelId=model, system=[{"text": system}],
        messages=[{"role": "user", "content": [{"text": f"CASE RECORD:\n{context}\n\nQUESTION: {question}"}]}],
        inferenceConfig={"maxTokens": 500, "temperature": 0})
    answer = result["output"]["message"]["content"][0]["text"].strip()
    audit(cnr, ident, "Asked the case assistant")
    return 200, {"answer": answer, "basis": "Answer generated by Amazon Bedrock from the case record you can access."}


# ---------------------------------------------------------------- scheduled reminders (EventBridge, daily)
def reminders(event=None, context=None):
    """Daily job: hearing tomorrow -> alert + e-mail; overdue document requests -> alert to the client."""
    ist_today = (datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)).date()
    tomorrow, today = (ist_today + timedelta(days=1)).isoformat(), ist_today.isoformat()
    sent = 0
    for entry in table().query(KeyConditionExpression=Key("pk").eq("CASEINDEX"))["Items"]:
        cnr = entry["sk"]
        items = case_items(cnr)
        meta = next((i for i in items if i["sk"] == "META"), None)
        if not meta:
            continue
        if meta.get("nextHearing") == tomorrow:
            uids = [m["uid"] for m in meta.get("members", [])]
            notify(uids, f"Hearing tomorrow in {meta.get('title')}", f"The case is listed on {tomorrow}.", f"#/case/{cnr}")
            sent += len(uids)
        for r in (i for i in items if i["sk"].startswith("REQ#")):
            if r.get("status") == "Requested" and r.get("due") and r["due"] < today:
                clients = [m["uid"] for m in meta.get("members", []) if m["role"] == LITIGANT and m.get("side") == r.get("side")]
                notify(clients, "Document overdue", f"'{r['title']}' was due on {r['due']} in {meta.get('title')}.",
                       f"#/case/{cnr}/documents")
                sent += len(clients)
    print(f"reminders sent: {sent}")
    return {"sent": sent}


CNR = r"(?P<cnr>[A-Z0-9]{16})"
ID = r"(?P<{}>[A-Za-z0-9_-]{{1,40}})"
ROUTES = [
    ("GET", r"/public/announcements", public_announcements, False),
    ("GET", r"/me", me, True),
    ("GET", r"/cases", list_cases, True),
    ("POST", r"/cases", create_case, True),
    ("GET", rf"/cases/{CNR}", get_case, True),
    ("POST", rf"/cases/{CNR}/preparation", save_preparation, True),
    ("POST", rf"/cases/{CNR}/file", file_case, True),
    ("POST", rf"/cases/{CNR}/messages", send_message, True),
    ("POST", rf"/cases/{CNR}/proceedings", record_proceeding, True),
    ("POST", rf"/cases/{CNR}/orders", issue_order, True),
    ("POST", rf"/cases/{CNR}/orders/{ID.format('oid')}/explain", explain_order, True),
    ("POST", rf"/cases/{CNR}/requests", create_request, True),
    ("POST", rf"/cases/{CNR}/requests/{ID.format('rid')}", update_request, True),
    ("POST", rf"/cases/{CNR}/documents", create_document, True),
    ("GET", rf"/cases/{CNR}/documents/{ID.format('did')}", document_url, True),
    ("POST", rf"/cases/{CNR}/notices/{ID.format('nid')}/ack", ack_notice, True),
    ("POST", rf"/cases/{CNR}/registry", registry_update, True),
    ("GET", rf"/cases/{CNR}/audit", audit_log, True),
    ("POST", r"/announcements", post_announcement, True),
    ("GET", rf"/public/case/{CNR}", public_case, False),
    ("POST", rf"/cases/{CNR}/members", add_member, True),
    ("POST", rf"/cases/{CNR}/issues", frame_issues, True),
    ("POST", rf"/cases/{CNR}/witnesses", add_witness, True),
    ("POST", rf"/cases/{CNR}/witnesses/{ID.format('wid')}", witness_status, True),
    ("POST", rf"/cases/{CNR}/judgment", record_judgment, True),
    ("POST", rf"/cases/{CNR}/appeal", record_appeal, True),
    ("POST", rf"/cases/{CNR}/legal-aid", request_legal_aid, True),
    ("POST", rf"/cases/{CNR}/ask", ask_case, True),
    ("GET", r"/legal-aid", list_legal_aid, True),
    ("POST", rf"/legal-aid/{ID.format('rid')}", decide_legal_aid, True),
    ("GET", r"/users", list_users, True),
    ("POST", r"/users", create_user, True),
    ("GET", r"/alerts", list_alerts, True),
    ("POST", r"/alerts/read", read_alerts, True),
    ("POST", r"/translate", translate, True),
]


def handler(event, context=None):
    method = event.get("requestContext", {}).get("http", {}).get("method", "GET")
    path = event.get("rawPath", "/").rstrip("/") or "/"
    try:
        for verb, pattern, fn, needs_auth in ROUTES:
            match = re.fullmatch(pattern, path)
            if match and verb == method:
                ident = identity(event) if needs_auth else None
                status, body = fn(event, ident, **match.groupdict())
                return respond(status, body)
        raise ApiError(404, "Route not found.")
    except ApiError as err:
        return respond(err.status, {"error": err.message})
    except Exception as err:  # noqa: BLE001 - never leak internals to the client
        print(f"Unhandled error on {method} {path}: {err!r}")
        return respond(500, {"error": "Internal error. The incident has been logged."})
