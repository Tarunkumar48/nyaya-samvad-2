"""Loads backend/sample_data.json into the DynamoDB table (used by scripts/seed.py and tests).

All data is fictional SAMPLE data. Day numbers are relative to `today`.
"""
import json
import re
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

DATA_FILE = Path(__file__).with_name("sample_data.json")


def load_sample():
    return json.loads(DATA_FILE.read_text(encoding="utf-8"))


def _day(today, offset):
    return (today + timedelta(days=int(offset))).isoformat()


def _stamp(today, offset, minute=0):
    moment = datetime.combine(today + timedelta(days=int(offset)), time(10, 30 + minute % 29), tzinfo=timezone.utc)
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def _text(today, value):
    return re.sub(r"\{d:([+-]?\d+)\}", lambda m: _day(today, m.group(1)), value or "")


def build_items(today=None):
    """Return (profiles, items) ready for put_item."""
    today = today or date.today()
    data = load_sample()
    names = {u["id"]: u["name"] for u in data["users"]}
    items = []
    for u in data["users"]:
        items.append({"pk": f"USER#{u['id']}", "sk": "PROFILE", "name": u["name"], "role": u["role"], "sample": True})
        items.append({"pk": "USERINDEX", "sk": u["id"], "name": u["name"], "role": u["role"]})
    for c in data["cases"]:
        cnr = c["cnr"]
        pk = f"CASE#{cnr}"
        members = [{**m, "name": names[m["uid"]]} for m in c["members"]]
        meta = {
            "pk": pk, "sk": "META", "cnr": cnr, "title": c["title"], "caseType": c["caseType"],
            "court": c["court"], "filedOn": _day(today, c["filedOn"]), "stage": c["stage"],
            "nextHearing": _day(today, c["nextHearing"]) if c["nextHearing"] is not None else None,
            "adjournments": c["adjournments"], "parties": c["parties"], "members": members,
            "scrutiny": c["scrutiny"], "service": c["service"], "lastReason": "", "sample": True,
        }
        if c.get("issues"):
            meta["issues"] = c["issues"]
        if c.get("outcome"):
            o = c["outcome"]
            meta["outcome"] = {"result": o["result"], "decree": o["decree"], "at": _day(today, o["day"])}
        if c.get("execution"):
            meta["execution"] = {"cnr": c["execution"]["cnr"], "filedOn": _day(today, c["execution"]["day"])}
        if c.get("linkedCnr"):
            meta["linkedCnr"] = c["linkedCnr"]
        for w in c.get("witnesses", []):
            items.append({"pk": pk, "sk": f"WIT#{w['id']}", "id": w["id"], "side": w["side"], "name": w["name"],
                          "kind": w["kind"], "status": w["status"], "by": "sample", "at": _stamp(today, -10)})
        last = [e for e in c["events"] if e.get("reason")]
        if last:
            meta["lastReason"] = last[-1]["reason"]
        items.append(meta)
        items.append({"pk": "CASEINDEX", "sk": cnr, "title": c["title"], "stage": c["stage"],
                      "nextHearing": meta["nextHearing"]})
        for m in c["members"]:
            items.append({"pk": f"USER#{m['uid']}", "sk": f"CASE#{cnr}", "side": m["side"], "role": m["role"]})
        for i, e in enumerate(c["events"]):
            at = _stamp(today, e["day"], i)
            ev = {"pk": pk, "sk": f"EVENT#{at}#{i:03d}", "text": _text(today, e["text"]), "stage": e["stage"],
                  "at": at, "by": "sample"}
            if e.get("reason"):
                ev["reason"] = e["reason"]
            items.append(ev)
        judge = next((m["uid"] for m in c["members"] if m["role"] == "Judge"), "judge1")
        for o in c["orders"]:
            items.append({"pk": pk, "sk": f"ORDER#{o['id']}", "id": o["id"], "title": o["title"],
                          "text": _text(today, o["text"]), "at": _stamp(today, o["day"]), "by": judge,
                          "explanation": _text(today, o.get("explanation", "")),
                          "explanationBy": "Sample explanation" if o.get("explanation") else "",
                          **({"kind": o["kind"]} if o.get("kind") else {})})
        for n in c["notices"]:
            items.append({"pk": pk, "sk": f"NOTICE#{n['id']}", "id": n["id"], "text": _text(today, n["text"]),
                          "at": _stamp(today, n["day"]), "by": judge,
                          "acks": {uid: _stamp(today, d) for uid, d in n.get("acks", {}).items()}})
        for d in c["documents"]:
            items.append({"pk": pk, "sk": f"DOC#{d['id']}", "id": d["id"], "name": d["name"], "docType": d["docType"],
                          "visibility": d["visibility"], "side": d["side"], "by": d["by"], "byName": names[d["by"]],
                          "at": _stamp(today, d["day"]), "s3Key": f"cases/{cnr}/{d['id']}/{d['name']}", "sample": True})
        for r in c["requests"]:
            items.append({"pk": pk, "sk": f"REQ#{r['id']}", "id": r["id"], "side": r["side"], "title": r["title"],
                          "due": _day(today, r["due"]), "status": r["status"], "by": r["by"],
                          "at": _stamp(today, min(r["due"], 0) - 2)})
        for i, m in enumerate(c["messages"]):
            at = _stamp(today, m["day"], i)
            items.append({"pk": pk, "sk": f"MSG#{at}#{i:03d}", "side": m["side"], "from": m["from"],
                          "fromName": names[m["from"]], "role": next(u["role"] for u in data["users"] if u["id"] == m["from"]),
                          "text": _text(today, m["text"]), "at": at})
    for a in data["announcements"]:
        at = _stamp(today, a["day"])
        items.append({"pk": "ANN", "sk": f"{at}#{a['id']}", "id": a["id"], "title": a["title"],
                      "body": _text(today, a["body"]), "category": a["category"], "at": at, "by": "registry1",
                      "sample": True})
    return data["users"], items


def write_items(table, items):
    with table.batch_writer() as batch:
        for item in items:
            batch.put_item(Item=item)
