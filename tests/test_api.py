"""Tests for the Lambda API against mocked AWS (moto). Run: pytest -q tests"""
import json
import os
import sys
from pathlib import Path

import boto3
import pytest
from moto import mock_aws

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "backend"), str(ROOT / "backend" / "src")]

os.environ.update({"AWS_DEFAULT_REGION": "ap-south-1", "AWS_ACCESS_KEY_ID": "test",
                   "AWS_SECRET_ACCESS_KEY": "test", "TABLE_NAME": "cases", "DOCS_BUCKET": "docs"})

import app  # noqa: E402
import sample_loader  # noqa: E402

USERS = {"rahul": "Litigant", "judge1": "Judge", "adv_menon": "Advocate", "adv_iyer": "Advocate", "asha": "Litigant",
         "vikram": "Litigant", "meera": "Litigant", "registry1": "Registry"}
OS421, OP118, EP76, FILING931, OS212 = ("KABN010004212026", "KABN010001182026", "KABN010000762026",
                                       "KABN010009312026", "KABN010002122025")


@pytest.fixture(autouse=True)
def aws():
    with mock_aws():
        app._clients.clear()
        ddb = boto3.resource("dynamodb")
        tbl = ddb.create_table(TableName="cases", BillingMode="PAY_PER_REQUEST",
                               KeySchema=[{"AttributeName": "pk", "KeyType": "HASH"},
                                          {"AttributeName": "sk", "KeyType": "RANGE"}],
                               AttributeDefinitions=[{"AttributeName": "pk", "AttributeType": "S"},
                                                     {"AttributeName": "sk", "AttributeType": "S"}])
        boto3.client("s3").create_bucket(Bucket="docs", CreateBucketConfiguration={"LocationConstraint": "ap-south-1"})
        pool = boto3.client("cognito-idp").create_user_pool(PoolName="p")["UserPool"]["Id"]
        for g in ("Judge", "Advocate", "Litigant", "Registry"):
            boto3.client("cognito-idp").create_group(GroupName=g, UserPoolId=pool)
        os.environ["USER_POOL_ID"] = pool
        _, items = sample_loader.build_items()
        sample_loader.write_items(tbl, items)
        yield


def call(user, method, path, body=None):
    event = {"rawPath": path, "requestContext": {"http": {"method": method}}, "body": json.dumps(body or {})}
    if user:
        event["requestContext"]["authorizer"] = {"jwt": {"claims": {
            "cognito:username": user, "cognito:groups": f"[{USERS[user]}]", "name": user}}}
    res = app.handler(event)
    return res["statusCode"], json.loads(res["body"])


def test_public_announcements_need_no_login():
    status, body = call(None, "GET", "/public/announcements")
    assert status == 200 and len(body["announcements"]) == 5


def test_no_token_is_rejected_on_private_route():
    status, _ = call(None, "GET", "/cases")
    assert status == 403


def test_litigant_sees_only_own_cases():
    status, body = call("asha", "GET", "/cases")
    assert status == 200
    assert {c["cnr"] for c in body["cases"]} == {OS421, EP76, OS212}
    assert call("asha", "GET", f"/cases/{OP118}")[0] == 403


def test_registry_sees_all_cases_but_no_private_channel():
    status, body = call("registry1", "GET", "/cases")
    assert len(body["cases"]) == 5
    status, view = call("registry1", "GET", f"/cases/{OS421}")
    assert status == 200 and view["messages"] == [] and view["requests"] == []
    assert all(d["visibility"] == "record" for d in view["documents"])


def test_judge_never_sees_advocate_client_channel():
    status, view = call("judge1", "GET", f"/cases/{OS421}")
    assert status == 200
    assert view["messages"] == [] and view["requests"] == []
    assert "Loan agreement (copy).pdf" not in [d["name"] for d in view["documents"]]
    assert call("judge1", "POST", f"/cases/{OS421}/messages", {"text": "hello"})[0] == 403


def test_each_side_sees_only_its_own_confidential_channel():
    _, plaintiff = call("adv_menon", "GET", f"/cases/{OS421}")
    _, defendant = call("adv_iyer", "GET", f"/cases/{OS421}")
    assert {m["side"] for m in plaintiff["messages"]} == {"P"}
    assert {m["side"] for m in defendant["messages"]} == {"R"}
    assert defendant["requests"] == []
    assert "Loan agreement (copy).pdf" not in [d["name"] for d in defendant["documents"]]


def test_judge_records_adjournment_and_parties_are_notified():
    status, _ = call("judge1", "POST", f"/cases/{OS421}/proceedings",
                     {"summary": "Witness absent.", "stage": 10, "nextHearing": "2030-01-15", "reason": "Witness absence"})
    assert status == 201
    _, view = call("asha", "GET", f"/cases/{OS421}")
    assert view["case"]["nextHearing"] == "2030-01-15"
    assert view["case"]["adjournments"] == 2
    assert any("2030-01-15" in n["text"] and n["myAck"] is None for n in view["notices"])
    assert "Witness absence" in view["flags"]


def test_only_judge_issues_orders():
    assert call("adv_menon", "POST", f"/cases/{OS421}/orders", {"title": "x", "text": "y"})[0] == 403
    status, order = call("judge1", "POST", f"/cases/{OS421}/orders", {"title": "Interim order", "text": "Status quo."})
    assert status == 201
    _, view = call("vikram", "GET", f"/cases/{OS421}")
    assert view["orders"][0]["title"] == "Interim order"


def test_notice_acknowledgement():
    _, view = call("asha", "GET", f"/cases/{OS421}")
    notice = next(n for n in view["notices"] if not n["myAck"])
    assert call("asha", "POST", f"/cases/{OS421}/notices/{notice['id']}/ack")[0] == 200
    _, view = call("asha", "GET", f"/cases/{OS421}")
    assert next(n for n in view["notices"] if n["id"] == notice["id"])["myAck"]
    assert call("judge1", "POST", f"/cases/{OS421}/notices/{notice['id']}/ack")[0] == 403


def test_document_request_workflow():
    status, req = call("adv_menon", "POST", f"/cases/{OS421}/requests", {"title": "Rent receipts", "due": "2030-01-10"})
    assert status == 201
    assert call("asha", "POST", f"/cases/{OS421}/requests/{req['id']}", {"status": "Verified"})[0] == 400
    assert call("asha", "POST", f"/cases/{OS421}/requests/{req['id']}", {"status": "Submitted"})[0] == 200
    assert call("vikram", "POST", f"/cases/{OS421}/requests/{req['id']}", {"status": "Submitted"})[0] == 404
    assert call("adv_menon", "POST", f"/cases/{OS421}/requests/{req['id']}", {"status": "Verified"})[0] == 200


def test_upload_gives_presigned_url_and_private_by_default_for_litigant():
    status, doc = call("asha", "POST", f"/cases/{OS421}/documents",
                       {"name": "Bank statement.pdf", "docType": "Bank records", "visibility": "record"})
    assert status == 201 and doc["uploadUrl"].startswith("https://")
    _, judge_view = call("judge1", "GET", f"/cases/{OS421}")
    assert "Bank statement.pdf" not in [d["name"] for d in judge_view["documents"]]
    assert call("judge1", "GET", f"/cases/{OS421}/documents/{doc['id']}")[0] == 404
    assert call("adv_menon", "GET", f"/cases/{OS421}/documents/{doc['id']}")[0] == 200


def test_registry_clears_scrutiny_and_lists_case():
    _, view = call("registry1", "GET", f"/cases/{FILING931}")
    assert "Filing defects pending" in view["flags"]
    assert call("registry1", "POST", f"/cases/{FILING931}/registry", {"scrutiny": {"status": "Cleared"}})[0] == 200
    _, view = call("registry1", "GET", f"/cases/{FILING931}")
    assert view["case"]["stage"] == 5 and "Filing defects pending" not in view["flags"]
    assert call("adv_iyer", "POST", f"/cases/{FILING931}/registry", {"scrutiny": {"status": "Cleared"}})[0] == 403


def test_service_flag_and_audit_access():
    _, view = call("judge1", "GET", f"/cases/{OP118}")
    assert "Non-service of summons" in view["flags"]
    assert any(f.startswith("Repeated adjournments") for f in view["flags"])
    status, log = call("registry1", "GET", f"/cases/{OP118}/audit")
    assert status == 200 and any(a["uid"] == "judge1" for a in log["audit"])
    assert call("meera", "GET", f"/cases/{OP118}/audit")[0] == 403


def test_explanation_disabled_without_model():
    assert call("asha", "POST", f"/cases/{OS421}/orders/o1/explain")[0] == 501


def test_only_registry_posts_announcements():
    assert call("adv_menon", "POST", "/announcements", {"title": "t", "body": "b", "category": "c"})[0] == 403
    assert call("registry1", "POST", "/announcements", {"title": "Holiday", "body": "Closed.", "category": "Court holiday"})[0] == 201
    assert len(call(None, "GET", "/public/announcements")[1]["announcements"]) == 6


def test_bad_input_is_rejected_cleanly():
    assert call("judge1", "POST", f"/cases/{OS421}/proceedings", {"summary": "x", "nextHearing": "15-01-2030"})[0] == 400
    assert call("judge1", "POST", f"/cases/{OS421}/proceedings", {"summary": "x", "stage": 40})[0] == 400
    assert call("asha", "GET", "/cases/NOTAREALCNR00000")[0] == 404


# ---------------------------------------------------------------- advocate-led case intake and filing

NEW_CASE = {"clientUid": "meera", "title": "O.S. (to be numbered)", "caseType": "Original Suit",
            "court": "Principal Court, Sample District", "ourLabel": "Plaintiff",
            "otherLabel": "Defendant", "otherName": "Sample Builders"}
BACKGROUND = {"facts": "Advance paid, flat not delivered.", "evidence": "Agreement, receipts.",
              "remedies": "Refund with interest.", "jurisdiction": "Property within district limits.",
              "assessment": "Documents are strong; delay in demand to be explained."}


def _upload(user, cnr, name, doc_type):
    return call(user, "POST", f"/cases/{cnr}/documents", {"name": name, "docType": doc_type})


def test_only_advocate_can_open_a_case():
    assert call("meera", "POST", "/cases", NEW_CASE)[0] == 403
    assert call("judge1", "POST", "/cases", NEW_CASE)[0] == 403
    assert call("registry1", "POST", "/cases", NEW_CASE)[0] == 403
    assert call("adv_menon", "POST", "/cases", {**NEW_CASE, "clientUid": "judge1"})[0] == 400
    status, body = call("adv_menon", "POST", "/cases", NEW_CASE)
    assert status == 201 and len(body["cnr"]) == 16


def test_draft_is_visible_to_advocate_and_client_but_not_registry():
    cnr = call("adv_menon", "POST", "/cases", NEW_CASE)[1]["cnr"]
    _, view = call("meera", "GET", f"/cases/{cnr}")
    assert view["case"]["filed"] is False and view["case"]["stage"] == 1
    assert view["permissions"]["file"] is False and view["readiness"]["ready"] is False
    assert call("registry1", "GET", f"/cases/{cnr}")[0] == 404
    assert cnr not in [c["cnr"] for c in call("registry1", "GET", "/cases")[1]["cases"]]
    assert call("registry1", "POST", f"/cases/{cnr}/registry", {"scrutiny": {"status": "Cleared"}})[0] == 404
    assert call("adv_iyer", "GET", f"/cases/{cnr}")[0] == 403


def test_client_cannot_prepare_or_file():
    cnr = call("adv_menon", "POST", "/cases", NEW_CASE)[1]["cnr"]
    assert call("meera", "POST", f"/cases/{cnr}/preparation", {"background": BACKGROUND})[0] == 403
    assert call("meera", "POST", f"/cases/{cnr}/file")[0] == 403


def test_filing_requires_complete_preparation_then_goes_to_registry():
    cnr = call("adv_menon", "POST", "/cases", NEW_CASE)[1]["cnr"]
    status, err = call("adv_menon", "POST", f"/cases/{cnr}/file")
    assert status == 400 and "Background analysis" in err["error"]
    assert call("adv_menon", "POST", f"/cases/{cnr}/preparation", {"background": BACKGROUND, "courtFeePaid": True})[0] == 200
    assert call("meera", "GET", f"/cases/{cnr}")[1]["case"]["stage"] == 2
    _upload("meera", cnr, "Receipts.pdf", "Bank records")          # client's supporting paper, stays private
    _upload("adv_menon", cnr, "Plaint.pdf", "Plaint")
    _upload("adv_menon", cnr, "Affidavit.pdf", "Affidavit")
    status, err = call("adv_menon", "POST", f"/cases/{cnr}/file")
    assert status == 400 and "Vakalatnama" in err["error"]
    _upload("adv_menon", cnr, "Vakalatnama.pdf", "Vakalatnama")
    assert call("adv_menon", "GET", f"/cases/{cnr}")[1]["readiness"]["ready"] is True
    assert call("adv_menon", "POST", f"/cases/{cnr}/file")[0] == 200
    assert call("adv_menon", "POST", f"/cases/{cnr}/file")[0] == 400   # cannot file twice
    status, view = call("registry1", "GET", f"/cases/{cnr}")
    assert status == 200 and view["case"]["stage"] == 3 and view["case"]["scrutiny"]["status"] == "Pending"
    names = [d["name"] for d in view["documents"]]
    assert {"Plaint.pdf", "Affidavit.pdf", "Vakalatnama.pdf"} <= set(names) and "Receipts.pdf" not in names
    assert any(n["text"].startswith("Case filed before the court") for n in call("meera", "GET", f"/cases/{cnr}")[1]["notices"])


def test_registry_clears_new_filing_and_assigns_judge():
    cnr = call("adv_menon", "POST", "/cases", NEW_CASE)[1]["cnr"]
    call("adv_menon", "POST", f"/cases/{cnr}/preparation", {"background": BACKGROUND, "courtFeePaid": True})
    for name, kind in (("Plaint.pdf", "Plaint"), ("Affidavit.pdf", "Affidavit"), ("Vakalatnama.pdf", "Vakalatnama")):
        _upload("adv_menon", cnr, name, kind)
    call("adv_menon", "POST", f"/cases/{cnr}/file")
    assert call("judge1", "GET", f"/cases/{cnr}")[0] == 403
    assert call("registry1", "POST", f"/cases/{cnr}/registry", {"scrutiny": {"status": "Cleared", "judgeUid": "asha"}})[0] == 400
    assert call("registry1", "POST", f"/cases/{cnr}/registry", {"scrutiny": {"status": "Cleared", "judgeUid": "judge1"}})[0] == 200
    status, view = call("judge1", "GET", f"/cases/{cnr}")
    assert status == 200 and view["case"]["stage"] == 5
    assert "preparation" not in view and view["messages"] == []   # advocate's analysis stays confidential



# ---------------------------------------------------------------- v2: stages 7 to 18 and stakeholder features

def test_registry_adds_respondent_advocate_appearance():
    status, _ = call("registry1", "POST", f"/cases/{OP118}/members", {"uid": "adv_iyer", "side": "R"})
    assert status == 201
    _, view = call("adv_iyer", "GET", f"/cases/{OP118}")
    assert view["mySide"] == "R"
    assert any("entered appearance" in e["text"] for e in view["events"])
    assert call("registry1", "POST", f"/cases/{OP118}/members", {"uid": "adv_iyer", "side": "R"})[0] == 400
    assert call("adv_menon", "POST", f"/cases/{OP118}/members", {"uid": "adv_iyer", "side": "R"})[0] == 403


def test_issues_witnesses_and_stage_progression():
    assert call("adv_menon", "POST", f"/cases/{OS421}/issues", {"issues": ["x"]})[0] == 403
    assert call("judge1", "POST", f"/cases/{OS421}/issues", {"issues": ["Whether X?", "To what relief?"]})[0] == 200
    status, wit = call("adv_menon", "POST", f"/cases/{OS421}/witnesses", {"name": "New witness", "kind": "Witness"})
    assert status == 201 and wit["side"] == "P"
    assert call("adv_menon", "POST", f"/cases/{OS421}/witnesses/{wit['id']}", {"status": "Discharged"})[0] == 403
    status, r = call("judge1", "POST", f"/cases/{OS421}/witnesses/{wit['id']}", {"status": "Examination-in-chief done"})
    assert status == 200 and r["stage"] == 11
    status, r = call("judge1", "POST", f"/cases/{OS421}/witnesses/{wit['id']}", {"status": "Cross-examination done"})
    assert r["stage"] == 12
    status, r = call("judge1", "POST", f"/cases/{OS421}/witnesses/w3", {"status": "Examination-in-chief done"})
    assert r["stage"] == 13
    _, view = call("vikram", "GET", f"/cases/{OS421}")
    assert view["case"]["issues"] == ["Whether X?", "To what relief?"] and len(view["witnesses"]) == 4


def test_judgment_decree_appeal_and_execution():
    assert call("adv_menon", "POST", f"/cases/{OS421}/judgment", {"outcome": "Allowed", "text": "x"})[0] == 403
    assert call("judge1", "POST", f"/cases/{OS421}/judgment", {"outcome": "Won", "text": "x"})[0] == 400
    status, _ = call("judge1", "POST", f"/cases/{OS421}/judgment",
                     {"outcome": "Partly allowed", "text": "Suit partly decreed.", "decree": True, "decreeText": "Decree for part amount."})
    assert status == 201
    _, view = call("asha", "GET", f"/cases/{OS421}")
    assert view["case"]["stage"] == 16 and view["case"]["outcome"]["result"] == "Partly allowed"
    assert [o["kind"] for o in view["orders"][:2]] in (["judgment", "decree"], ["decree", "judgment"])
    assert call("judge1", "POST", f"/cases/{OS421}/judgment", {"outcome": "Allowed", "text": "again"})[0] == 400
    # appeal by the defendant's advocate
    assert call("asha", "POST", f"/cases/{OS421}/appeal", {"court": "High Court", "filedOn": "2030-01-01"})[0] == 403
    assert call("adv_iyer", "POST", f"/cases/{OS421}/appeal", {"court": "High Court of Karnataka", "filedOn": "2030-01-01"})[0] == 201
    assert call("adv_iyer", "GET", f"/cases/{OS421}")[1]["case"]["stage"] == 18
    # execution petition linked to the decree, filed by the decree holder's advocate
    ep = {"clientUid": "asha", "title": "E.P. (to be numbered)", "caseType": "Execution Petition", "court": "Principal Court",
          "ourLabel": "Decree holder", "otherLabel": "Judgment debtor", "otherName": "Vikram Das", "linkedCnr": OS421}
    assert call("adv_menon", "POST", "/cases", {**ep, "linkedCnr": OP118, "clientUid": "meera"})[0] == 400   # no decree there
    assert call("adv_menon", "POST", "/cases", {**ep, "caseType": "Original Suit"})[0] == 400                # wrong case type
    assert call("adv_menon", "POST", "/cases", {**ep, "clientUid": "vikram"})[0] == 400                      # not his party
    status, body = call("adv_menon", "POST", "/cases", ep)
    assert status == 201
    cnr = body["cnr"]
    call("adv_menon", "POST", f"/cases/{cnr}/preparation", {"background": {k: "x" for k in ("facts", "evidence", "remedies", "jurisdiction", "assessment")}, "courtFeePaid": True})
    for name, kind in (("EP.pdf", "Petition"), ("Aff.pdf", "Affidavit"), ("V.pdf", "Vakalatnama")):
        call("adv_menon", "POST", f"/cases/{cnr}/documents", {"name": name, "docType": kind})
    assert call("adv_menon", "POST", f"/cases/{cnr}/file")[0] == 200
    assert call("adv_menon", "GET", f"/cases/{cnr}")[1]["case"]["stage"] == 17
    assert call("adv_menon", "GET", f"/cases/{OS421}")[1]["case"]["execution"]["cnr"] == cnr


def test_registry_creates_accounts_and_lists_users():
    assert call("adv_menon", "POST", "/users", {"uid": "newadv", "name": "Adv. New", "role": "Advocate"})[0] == 403
    assert call("registry1", "POST", "/users", {"uid": "Bad Id", "name": "x", "role": "Advocate"})[0] == 400
    status, body = call("registry1", "POST", "/users", {"uid": "adv_rao", "name": "Adv. P. Rao", "role": "Advocate", "email": "rao@example.com"})
    assert status == 201 and len(body["temporaryPassword"]) >= 12
    users = boto3.client("cognito-idp").list_users(UserPoolId=os.environ["USER_POOL_ID"])["Users"]
    assert any(u["Username"] == "adv_rao" for u in users)
    assert call("registry1", "POST", "/users", {"uid": "adv_rao", "name": "dup", "role": "Advocate"})[0] == 400
    event = {"rawPath": "/users", "queryStringParameters": {"role": "Advocate"}, "requestContext": {"http": {"method": "GET"},
             "authorizer": {"jwt": {"claims": {"cognito:username": "registry1", "cognito:groups": "[Registry]"}}}}}
    advs = json.loads(app.handler(event)["body"])["users"]
    assert {"adv_menon", "adv_iyer", "adv_rao"} <= {u["uid"] for u in advs} and all(u["role"] == "Advocate" for u in advs)


def test_legal_aid_request_and_assignment():
    assert call("adv_menon", "POST", f"/cases/{OP118}/legal-aid", {"reason": "x"})[0] == 403
    status, req = call("rahul", "POST", f"/cases/{OP118}/legal-aid", {"reason": "Cannot afford an advocate."})
    assert status == 201 and req["side"] == "R"
    assert call("rahul", "GET", f"/cases/{OP118}")[1]["legalAid"][0]["status"] == "Pending"
    assert call("meera", "GET", f"/cases/{OP118}")[1]["legalAid"] == []          # other side cannot see it
    assert call("adv_menon", "GET", "/legal-aid")[0] == 403
    assert len(call("registry1", "GET", "/legal-aid")[1]["requests"]) == 1
    assert call("registry1", "POST", f"/legal-aid/{req['id']}", {"status": "Assigned", "advocateUid": "asha"})[0] == 400
    assert call("registry1", "POST", f"/legal-aid/{req['id']}", {"status": "Assigned", "advocateUid": "adv_iyer"})[0] == 200
    _, view = call("adv_iyer", "GET", f"/cases/{OP118}")
    assert view["mySide"] == "R"
    assert call("rahul", "GET", f"/cases/{OP118}")[1]["legalAid"][0]["status"] == "Assigned"


def test_alerts_follow_official_notices():
    before = call("asha", "GET", "/alerts")[1]["unread"]
    call("judge1", "POST", f"/cases/{OS421}/orders", {"title": "Interim order", "text": "Status quo."})
    alerts = call("asha", "GET", "/alerts")[1]
    assert alerts["unread"] == before + 1 and "Interim order" in alerts["alerts"][0]["text"]
    assert call("asha", "POST", "/alerts/read")[0] == 200
    assert call("asha", "GET", "/alerts")[1]["unread"] == 0
    assert call("judge1", "GET", "/alerts")[1]["unread"] == 0      # judges do not get party notices


def test_public_case_status_hides_parties_and_drafts():
    status, body = call(None, "GET", f"/public/case/{OS421}")
    assert status == 200 and body["stageName"] == "Evidence Stage" and "parties" not in body and "members" not in body
    assert "Asha" not in json.dumps(body)
    cnr = call("adv_menon", "POST", "/cases", NEW_CASE)[1]["cnr"]
    assert call(None, "GET", f"/public/case/{cnr}")[0] == 404


def test_ai_and_translation_off_unless_configured():
    assert call("asha", "POST", f"/cases/{OS421}/ask", {"question": "What next?"})[0] == 501
    assert call("asha", "POST", "/translate", {"text": "Hello", "target": "hi"})[0] == 501


def test_assistant_context_respects_access():
    _, view = call("judge1", "GET", f"/cases/{OS421}")
    ctx = app.record_context(view)
    assert "Bank statements" not in ctx and "Issues framed" in ctx       # judge context has no private requests
    _, view = call("asha", "GET", f"/cases/{OS421}")
    assert "Bank statements" in app.record_context(view)


def test_daily_reminders_alert_parties():
    from datetime import datetime, timedelta, timezone
    tomorrow = ((datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)).date() + timedelta(days=1)).isoformat()
    call("judge1", "POST", f"/cases/{OP118}/proceedings", {"summary": "Listed.", "nextHearing": tomorrow})
    call("meera", "POST", "/alerts/read")
    result = app.reminders()
    assert result["sent"] >= 2
    assert any("Hearing tomorrow" in a["text"] for a in call("meera", "GET", "/alerts")[1]["alerts"])


def test_registration_gives_case_number_and_clears_provisional():
    cnr = call("adv_menon", "POST", "/cases", NEW_CASE)[1]["cnr"]
    call("adv_menon", "POST", f"/cases/{cnr}/preparation", {"background": {k: "x" for k in ("facts", "evidence", "remedies", "jurisdiction", "assessment")}, "courtFeePaid": True})
    for name, kind in (("P.pdf", "Plaint"), ("A.pdf", "Affidavit"), ("V.pdf", "Vakalatnama")):
        call("adv_menon", "POST", f"/cases/{cnr}/documents", {"name": name, "docType": kind})
    call("adv_menon", "POST", f"/cases/{cnr}/file")
    call("registry1", "POST", f"/cases/{cnr}/registry", {"scrutiny": {"status": "Cleared", "judgeUid": "judge1", "caseNumber": "O.S. No. 512/2026"}})
    case = call("meera", "GET", f"/cases/{cnr}")[1]["case"]
    assert case["title"] == "O.S. No. 512/2026" and case["provisional"] is False
    assert call(None, "GET", f"/public/case/{cnr}")[1]["title"] == "O.S. No. 512/2026"
