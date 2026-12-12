# Nyaya Samvad - Unified Case Communication Platform (hackathon prototype)

One official, secure channel for Judges, Advocates, Litigants and the Court Registry,
with factual tracking of the 18 stages of a case. Built on AWS.

> Prototype for demonstration. Not an official Government of India website.
> All cases, names and orders are fictional SAMPLE data.

## What is in the box

```
frontend/            Static website (no build step). Works offline in demo mode.
  index.html
  assets/css/styles.css
  assets/js/config.js       demo mode by default; deploy script points it at AWS
  assets/js/content.js      18 stages, delay reasons, documents, official figures, seal
  assets/js/api.js          AWS adapter (Cognito + API) and demo adapter (same rules)
  assets/js/app.js          pages, dashboards, case room
  assets/js/sample-data.js  generated from backend/sample_data.json
backend/
  template.yaml             AWS SAM: Cognito, API Gateway, Lambda, DynamoDB, S3, CloudFront
  src/app.py                the API and the daily reminder job (Python 3.12)
  sample_data.json          single source of sample cases
  sample_loader.py
scripts/
  seed.py                   creates demo accounts + loads sample cases
  deploy_frontend.py        writes config.js, uploads site, invalidates CloudFront
  build_sample_js.py        regenerates sample-data.js after editing sample_data.json
tests/test_api.py           32 tests: access rules, all 18 stages, accounts, legal aid, alerts, reminders (pytest + moto)
```

## AWS architecture (region ap-south-1, Mumbai)

| Need | AWS service |
| --- | --- |
| One sign-in for all roles | Amazon Cognito user pool, groups Judge / Advocate / Litigant / Registry |
| API | Amazon API Gateway HTTP API with Cognito JWT authoriser |
| Business logic and access rules | AWS Lambda (Python 3.12, arm64) |
| Case records, notices, messages, audit | Amazon DynamoDB (on-demand, encrypted, point-in-time recovery) |
| Case documents | Amazon S3 private bucket, encrypted, versioned, pre-signed URLs only |
| Website | Amazon S3 + Amazon CloudFront (Origin Access Control) |
| Plain-language explanation of orders, case assistant, judge's case brief (optional) | Amazon Bedrock (Converse API), answering only from the record the user may see |
| Orders and notices in Indian languages | Amazon Translate (Hindi, Kannada, Tamil, Telugu, Marathi, Bengali, Malayalam, Gujarati) |
| E-mail copies of official notices and reminders (optional) | Amazon SES |
| Daily 08:00 IST reminders: hearings tomorrow, overdue documents | Amazon EventBridge Scheduler + Lambda |
| Account creation by the Registry, first-sign-in password change | Amazon Cognito admin APIs, NEW_PASSWORD_REQUIRED challenge |
| Abuse protection | API Gateway throttling (20 req/s, burst 50), CORS restricted by `AllowedOrigin` |

## Deploy tonight (about 20 minutes)

Prerequisites on your laptop: AWS CLI v2 (`aws configure`, region `ap-south-1`), AWS SAM CLI, Python 3.10+.

```bash
pip install boto3
cd backend
sam build
sam deploy --guided --stack-name nyaya-samvad --region ap-south-1 --capabilities CAPABILITY_IAM
#   BedrockModelId: leave empty (or paste a model/inference-profile ID enabled in Bedrock)
#   CreateWebsiteHosting: true   (use false if CloudFront is not yet enabled on a brand-new account)
#   EnableTranslate: true        (Amazon Translate, pay per character)
#   SesSender: leave empty, or an e-mail verified in Amazon SES (sandbox: recipients must be verified too)
#   AllowedOrigin: * for tonight; later the CloudFront URL printed by deploy_frontend.py
cd ..
python scripts/seed.py --stack nyaya-samvad --region ap-south-1          # asks for one demo password
python scripts/deploy_frontend.py --stack nyaya-samvad --region ap-south-1
```

The last command prints the website URL. Sign in with any sample account and the password you chose:
`judge1`, `adv_menon`, `adv_iyer`, `asha`, `vikram`, `meera`, `rahul`, `registry1`.
Accounts that the Registry creates from its dashboard get a temporary password and must set a new one at first sign-in.
Password rule: at least 10 characters with upper case, lower case and a number.

If you deployed with `CreateWebsiteHosting=false`, the deploy script creates `dist/nyaya-samvad-site.zip`.
Upload it in AWS Amplify console > Create new app > Deploy without Git.

### Turning on the Bedrock explanation
In the Bedrock console (ap-south-1), enable access to a text model, copy its model ID or inference profile ID,
then redeploy: `sam deploy --parameter-overrides BedrockModelId=<id>`. The "Request plain-language explanation"
button on orders then works. The explanation is always shown separately from the order and labelled.

## What each stakeholder can do (v2)

| Stage | Who acts on the platform |
| --- | --- |
| 1-3 Consultation, drafting, filing | Advocate opens the case, records the background analysis, uploads pleading, affidavit and vakalatnama, confirms court fee, files |
| 4 Scrutiny | Registry clears (assigns the case number and judge) or notes defects |
| 5-6 First hearing, service | Judge records proceedings and the next date; Registry records service of summons |
| 7 Appearance | Registry links the opposite party and their advocate |
| 8 Reply | Judge records the written statement in proceedings |
| 9 Issues | Judge frames issues; every party is notified |
| 10-13 Evidence | Advocates list witnesses; judge marks examination-in-chief, cross-examination, absence (stage moves automatically) |
| 14 Arguments | Judge records proceedings |
| 15-16 Judgment, decree | Judge delivers the judgment with outcome and draws the decree |
| 17 Execution | Decree holder's advocate files an execution petition linked to the decree |
| 18 Appeal | Either side's advocate records the appeal |

Also: alerts bell for every notice, e-mail copies (SES), daily reminders, translation of orders, case assistant,
public case-status lookup by CNR (no party names), cause list by date with CSV export, Registry analytics,
legal-aid requests and advocate assignment, calendar (.ics) export of hearing dates, hearing-clash warning for
advocates, audit log CSV export.


[![Architecture diagram of tarunkumar48/nyaya-samvad-2](https://gitdiagram.com/tarunkumar48/nyaya-samvad-2/diagram.png)](https://gitdiagram.com/tarunkumar48/nyaya-samvad-2?utm_source=readme&utm_medium=picture)
## Run locally (demo mode, no AWS)

```bash
cd frontend
python -m http.server 8080      # open http://localhost:8080
```
Demo mode keeps the same access rules in the browser and stores changes in localStorage.
"Reset sample data" is on the About page.

## Tests

```bash
pip install pytest boto3 "moto[dynamodb,s3]"
pytest -q tests
```

## Advocate-led case filing

A case is opened and filed by the advocate, never by the client:

1. **Open case** (Advocate dashboard > Open a new case): after consultation, the advocate opens the case for a
   client account issued by the Registry. The case starts at Stage 1 and is visible only to the advocate and the client.
2. **Prepare** (Case preparation tab): the advocate records the background analysis (facts, evidence, legal remedies,
   jurisdiction, chances of success) and uploads the drafted plaint or petition, affidavit and vakalatnama.
   The client can read the analysis, upload supporting papers to the advocate and send messages.
3. **File before court**: enabled only when the filing checklist is complete. Filing moves the case to Stage 3,
   places the pleading, affidavit and vakalatnama on the court record and sends the case to Registry scrutiny.
   The client's supporting papers and the advocate's analysis stay confidential.
4. **Registry scrutiny**: the Registry notes defects or clears the filing and assigns the case to a Judge.

## Access rules (enforced in Lambda)

| | Judge | Advocate | Litigant | Registry |
| --- | --- | --- | --- | --- |
| Official record: orders, notices, proceedings, filed documents | Assigned cases | Own cases | Own cases | All cases |
| Confidential advocate-client messages and private documents | No | Own side only | Own side only | No |
| Open a case for a client, prepare and file it | No | Yes | No | No |
| See a case before it is filed | No | Yes | Yes (own) | No |
| Record proceedings, pass orders | Yes | No | No | No |
| Request documents from client / mark verified | No | Yes | Submit only | No |
| Acknowledge official notices | No | Yes | Yes | No |
| Scrutiny of filings, service of summons, announcements | No | No | No | Yes |
| Audit record | Yes | No | No | Yes |

## Clean up after the event

```bash
aws s3 rm s3://<WebsiteBucketName> --recursive
aws s3 rm s3://<DocumentsBucketName> --recursive   # versioned: empty it in the console if deletion fails
sam delete --stack-name nyaya-samvad --region ap-south-1
```

## Official sources used on the site
- Rajya Sabha replies, Budget Session 2026, Department of Justice: https://www.doj.gov.in/static/uploads/2026/04/b7b4da487543be9a9f1d1558d06d76d2.pdf
- PIB, The Digital Transformation of the Indian Judiciary, 07.08.2026: https://static.pib.gov.in/WriteReadData/specificdocs/documents/2026/aug/doc202687946901.pdf
- eCommittee, Digital Courts Vision & Roadmap, Phase III: https://cdnbbsr.s3waas.gov.in/s388ef51f0bf911e452e8dbb1d807a81ab/uploads/2023/04/2023042088.pdf
- PIB, DPDP Rules 2025 notified: https://pib.gov.in/PressReleasePage.aspx?PRID=2190655
