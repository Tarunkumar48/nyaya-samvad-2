/* Static content: stages of proceedings (from the step-by-step court procedure provided for the project),
   official figures with sources, icons and the original seal. */
(function () {
  "use strict";

  const STAGES = [
    { n: 1, title: "Consultation with Advocate", summary: "The first stage is legal consultation. A proper legal strategy is prepared before filing.", points: ["Facts of the case", "Available evidence", "Legal remedies", "Jurisdiction", "Chances of success"] },
    { n: 2, title: "Drafting of Case", summary: "Depending on the nature of the dispute, a plaint, petition, complaint, application or written statement is drafted.", points: ["Facts", "Legal grounds", "Relief sought"] },
    { n: 3, title: "Filing Before Court", summary: "The case is filed before the competent court having jurisdiction.", points: ["Main petition", "Supporting documents", "Affidavit", "Vakalatnama", "Court fee"] },
    { n: 4, title: "Scrutiny by Court Registry", summary: "The Registry examines the filing. Any defects must be corrected before listing.", points: ["Documentation", "Court fee", "Filing defects", "Jurisdiction issues"] },
    { n: 5, title: "First Hearing", summary: "The matter comes before the Court for the first time.", points: ["Issue notice", "Pass interim orders", "Fix next date", "Seek clarification"] },
    { n: 6, title: "Service of Notice / Summons", summary: "The opposite party is informed. Without service, proceedings usually cannot move forward.", points: ["Summons", "Court notice", "Registered post", "Electronic methods (where permitted)"] },
    { n: 7, title: "Appearance of Opposite Party", summary: "The opposite party appears before the Court, either personally or through an advocate.", points: [] },
    { n: 8, title: "Filing of Reply", summary: "The opposite party files its reply. This stage identifies the disputed issues.", points: ["Written statement", "Reply", "Objections", "Defence documents"] },
    { n: 9, title: "Framing of Issues", summary: "The Court identifies the questions it must decide. These are called issues.", points: ["Questions of fact", "Questions of law", "Matters requiring evidence"] },
    { n: 10, title: "Evidence Stage", summary: "One of the most important stages. Parties produce their evidence.", points: ["Documents", "Witnesses", "Expert reports", "Electronic evidence"] },
    { n: 11, title: "Examination-in-Chief", summary: "Witnesses present their evidence before the Court, usually through affidavits.", points: [] },
    { n: 12, title: "Cross-Examination", summary: "The opposite party tests the witness's version.", points: ["Test credibility", "Discover contradictions", "Challenge evidence"] },
    { n: 13, title: "Defence Evidence", summary: "After the first party completes its evidence, the opposite side may produce its own evidence.", points: [] },
    { n: 14, title: "Final Arguments", summary: "Advocates summarise their case. The Court hears both sides before deciding.", points: ["Facts", "Evidence", "Legal provisions", "Judgments"] },
    { n: 15, title: "Judgment", summary: "After hearing arguments, the Court delivers its judgment.", points: ["Allow the case", "Dismiss the case", "Grant partial relief"] },
    { n: 16, title: "Decree or Final Order", summary: "The Court passes a decree or final order recording the outcome.", points: [] },
    { n: 17, title: "Execution Proceedings", summary: "Winning a case does not always mean immediate relief. Execution proceedings may be required.", points: ["Recovery of money", "Possession of property", "Enforcement of decree", "Compliance with court orders"] },
    { n: 18, title: "Appeal", summary: "A party dissatisfied with the judgment may file an appeal before the higher court.", points: ["Confirm order", "Modify order", "Set aside order", "Remand matter"] },
  ];

  const DELAY_REASONS = ["Non-service of summons", "Adjournments", "Witness absence", "Incomplete documents", "Multiple parties", "Complex legal issues"];
  const ADJOURN_REASONS = ["Non-service of summons", "Adjournment sought by party", "Witness absence", "Incomplete documents", "Multiple parties", "Complex legal issues", "Other"];
  const DOCUMENTS_REQUIRED = ["Identity proof", "Relevant agreements", "Property documents", "Bank records", "Photographs", "Correspondence", "Witness details"];
  const DOC_TYPES = ["Plaint", "Petition", "Written statement", "Affidavit", "Vakalatnama", "Application", "Evidence affidavit"].concat(DOCUMENTS_REQUIRED, ["Other"]);
  const ANN_CATEGORIES = ["Court holiday", "Change in court timings", "Cause list", "Lok Adalat", "Legal aid", "Mediation", "Filing guidelines", "Service interruption"];

  const DOJ_RS_2026 = "https://www.doj.gov.in/static/uploads/2026/04/b7b4da487543be9a9f1d1558d06d76d2.pdf";
  const PIB_AUG_2026 = "https://static.pib.gov.in/WriteReadData/specificdocs/documents/2026/aug/doc202687946901.pdf";
  const STATS = [
    { num: "4,95,49,089", label: "cases pending in district and subordinate courts", src: "Rajya Sabha USQ 2352, 12.03.2026 (NJDG data as on 09.03.2026)", url: DOJ_RS_2026 },
    { num: "64,01,789", label: "cases pending in the High Courts", src: "Rajya Sabha USQ 2352, 12.03.2026 (NJDG data as on 09.03.2026)", url: DOJ_RS_2026 },
    { num: "4 lakh + 6 lakh", label: "SMS and e-mails sent daily as one-way case updates", src: "PIB, The Digital Transformation of the Indian Judiciary, 07.08.2026", url: PIB_AUG_2026 },
    { num: "2,584", label: "e-Sewa Kendras for assisted access (49 in High Courts, 2,535 in District Courts, 30.06.2026)", src: "PIB, The Digital Transformation of the Indian Judiciary, 07.08.2026", url: PIB_AUG_2026 },
  ];
  const SOURCES = [
    { title: "Rajya Sabha replies, Budget Session 2026 - Department of Justice", url: DOJ_RS_2026 },
    { title: "The Digital Transformation of the Indian Judiciary - PIB, 07.08.2026", url: PIB_AUG_2026 },
    { title: "Digital Courts Vision & Roadmap, eCourts Phase III - eCommittee, Supreme Court of India", url: "https://cdnbbsr.s3waas.gov.in/s388ef51f0bf911e452e8dbb1d807a81ab/uploads/2023/04/2023042088.pdf" },
    { title: "National Judicial Data Grid", url: "https://njdg.ecourts.gov.in" },
    { title: "DPDP Rules, 2025 notified - PIB, 17.11.2025", url: "https://pib.gov.in/PressReleasePage.aspx?PRID=2190655" },
  ];

  const ICONS = {
    scale: '<path d="M12 3v18M7 21h10M5 7h14M5 7l-3 7a3 3 0 0 0 6 0L5 7zm14 0-3 7a3 3 0 0 0 6 0l-3-7z"/>',
    gavel: '<path d="m14 13-8.5 8.5a2.1 2.1 0 0 1-3-3L11 10"/><path d="m16 16 6-6M8 8l6-6M9 7l8 8M21 11l-8-8"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18"/>',
    building: '<path d="M3 21h18M5 21V10l7-5 7 5v11M9 21v-6h6v6M9 12h.01M15 12h.01"/>',
    file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h6"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    megaphone: '<path d="m3 11 18-5v12L3 13v-2zM11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
    flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1zM4 22v-7"/>',
    menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
    eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  };
  function icon(name, cls) {
    return '<svg class="' + (cls || "") + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || "") + "</svg>";
  }

  let sealCount = 0;
  /* Original seal: balance scale over an open book inside a double gold ring.
     Not the State Emblem of India and not modelled on it. */
  function seal(cls, light) {
    const id = "s" + (++sealCount);
    const textFill = light ? "#F3E4C2" : "#6B5131";
    const inner = light ? "rgba(255,248,232,0.06)" : "#FBF6EC";
    return (
      '<svg class="' + (cls || "") + '" viewBox="0 0 200 200" role="img" aria-label="Nyaya Samvad seal">' +
      "<defs>" +
      '<linearGradient id="' + id + 'g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F1DDB0"/><stop offset=".45" stop-color="#C29B5E"/><stop offset="1" stop-color="#7A5A2E"/></linearGradient>' +
      '<radialGradient id="' + id + 'r" cx=".5" cy=".42" r=".6"><stop offset="0" stop-color="#FFF7E6" stop-opacity="' + (light ? ".16" : ".9") + '"/><stop offset="1" stop-color="#E9D6AE" stop-opacity="' + (light ? ".02" : ".35") + '"/></radialGradient>' +
      '<path id="' + id + 't" d="M 32 100 A 68 68 0 0 1 168 100"/>' +
      '<path id="' + id + 'b" d="M 21 100 A 79 79 0 0 0 179 100"/>' +
      "</defs>" +
      '<circle cx="100" cy="100" r="96" fill="' + inner + '" stroke="url(#' + id + 'g)" stroke-width="3.2"/>' +
      '<circle cx="100" cy="100" r="89.5" fill="none" stroke="url(#' + id + 'g)" stroke-width="1"/>' +
      '<circle cx="100" cy="100" r="58" fill="url(#' + id + 'r)" stroke="url(#' + id + 'g)" stroke-width="1.6"/>' +
      '<circle cx="100" cy="100" r="53" fill="none" stroke="url(#' + id + 'g)" stroke-width=".6" stroke-dasharray="1.5 3"/>' +
      '<text fill="' + textFill + '" font-family="Noto Serif, Georgia, serif" font-weight="700" font-size="13" letter-spacing="3.2"><textPath href="#' + id + 't" startOffset="50%" text-anchor="middle">NYAYA SAMVAD</textPath></text>' +
      '<text fill="' + textFill + '" font-family="Noto Sans Devanagari, Mangal, sans-serif" font-weight="600" font-size="14" letter-spacing="1"><textPath href="#' + id + 'b" startOffset="50%" text-anchor="middle">न्याय संवाद</textPath></text>' +
      '<g fill="url(#' + id + 'g)"><path d="M23 100l4-4 4 4-4 4z"/><path d="M169 100l4-4 4 4-4 4z"/></g>' +
      '<g fill="none" stroke="url(#' + id + 'g)" stroke-linecap="round" stroke-linejoin="round">' +
      '<circle cx="100" cy="60" r="3.2" fill="url(#' + id + 'g)" stroke="none"/>' +
      '<path d="M100 64v62" stroke-width="3.2"/>' +
      '<path d="M66 75 Q100 66 134 75" stroke-width="2.6"/>' +
      '<path d="M68 75 L58 99 M68 75 L78 99 M132 75 L122 99 M132 75 L142 99" stroke-width="1.1"/>' +
      "</g>" +
      '<g fill="url(#' + id + 'g)">' +
      '<path d="M55 99 Q68 112 81 99 Z"/><path d="M119 99 Q132 112 145 99 Z"/>' +
      '<path d="M88 126 H112 L118 133 H82 Z"/>' +
      '<path d="M70 140 Q85 134 99 139 V150 Q85 145 70 150 Z"/><path d="M130 140 Q115 134 101 139 V150 Q115 145 130 150 Z"/>' +
      "</g>" +
      "</svg>"
    );
  }

  window.NS_CONTENT = { STAGES, DELAY_REASONS, ADJOURN_REASONS, DOCUMENTS_REQUIRED, DOC_TYPES, ANN_CATEGORIES, STATS, SOURCES, icon, seal };
})();
