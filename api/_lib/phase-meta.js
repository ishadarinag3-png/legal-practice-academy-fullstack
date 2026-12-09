// phase-meta.js — the 20 phase titles, as stored (Phase 3, Worker C).
// English titles are copied VERBATIM from the syllabus roadmap
// (index.html roadmap lines "Phase NN — <title> · x/10", and
// phase0/curriculum-record.md §2 "Phase list"). Do not reword them here;
// test/phase.test.mjs proves they match the roadmap byte-for-byte.
//
// Punjabi titles exist ONLY where a source file stores one:
//   phase 2 — the Phase 2 heading in index.html
//             ("ਮੁਵੱਕਲ ਅਤੇ ਕੇਸ ਦੀ ਮੁੱਢਲੀ ਜਾਂਚ");
//   phase 3 — the Phase 3 heading in content-source/phase03-content.js
//             ("ਕਾਨੂੰਨੀ ਹੱਕਾਂ ਦੀ ਪਛਾਣ");
//   phase 4 — the Phase 4 heading in content-source/phase04-content.js
//             ("ਸਹੀ ਕਾਨੂੰਨੀ ਰਾਹਤ ਦੀ ਚੋਣ").
// Every other phase has title_pa: null. That is honest, not missing data:
// no Punjabi phase title is stored anywhere for phases 1 and 5–20, and
// this project never invents translations (no automatic translation).
// A Punjabi phase title may only be added here when the owner supplies
// the wording or it appears in a source file.

export const PHASES = [
  { phase_no: 1, title_en: 'Civil law foundations', title_pa: null, chapter_from: 1, chapter_to: 10 },
  { phase_no: 2, title_en: 'Client consultation and factual investigation', title_pa: 'ਮੁਵੱਕਲ ਅਤੇ ਕੇਸ ਦੀ ਮੁੱਢਲੀ ਜਾਂਚ', chapter_from: 11, chapter_to: 20 },
  { phase_no: 3, title_en: 'Identification of substantive legal rights', title_pa: 'ਕਾਨੂੰਨੀ ਹੱਕਾਂ ਦੀ ਪਛਾਣ', chapter_from: 21, chapter_to: 30 },
  { phase_no: 4, title_en: 'Selection of legal remedy', title_pa: 'ਸਹੀ ਕਾਨੂੰਨੀ ਰਾਹਤ ਦੀ ਚੋਣ', chapter_from: 31, chapter_to: 40 },
  { phase_no: 5, title_en: 'Jurisdiction and maintainability', title_pa: null, chapter_from: 41, chapter_to: 50 },
  { phase_no: 6, title_en: 'Limitation, court fees and valuation', title_pa: null, chapter_from: 51, chapter_to: 60 },
  { phase_no: 7, title_en: 'Notices and pre-litigation procedures', title_pa: null, chapter_from: 61, chapter_to: 70 },
  { phase_no: 8, title_en: 'Collection and verification of documents', title_pa: null, chapter_from: 71, chapter_to: 80 },
  { phase_no: 9, title_en: 'Drafting and institution of suit', title_pa: null, chapter_from: 81, chapter_to: 90 },
  { phase_no: 10, title_en: 'Summons, appearance and defence', title_pa: null, chapter_from: 91, chapter_to: 100 },
  { phase_no: 11, title_en: 'Interim relief and incidental proceedings', title_pa: null, chapter_from: 101, chapter_to: 110 },
  { phase_no: 12, title_en: 'Pre-trial proceedings and framing of Issues', title_pa: null, chapter_from: 111, chapter_to: 120 },
  { phase_no: 13, title_en: 'Plaintiff Evidence', title_pa: null, chapter_from: 121, chapter_to: 130 },
  { phase_no: 14, title_en: 'Defendant Evidence', title_pa: null, chapter_from: 131, chapter_to: 140 },
  { phase_no: 15, title_en: 'Final Arguments', title_pa: null, chapter_from: 141, chapter_to: 150 },
  { phase_no: 16, title_en: 'Judgment and Decree', title_pa: null, chapter_from: 151, chapter_to: 160 },
  { phase_no: 17, title_en: 'Execution and enforcement', title_pa: null, chapter_from: 161, chapter_to: 170 },
  { phase_no: 18, title_en: 'Appeals, Review and Revision', title_pa: null, chapter_from: 171, chapter_to: 180 },
  { phase_no: 19, title_en: 'Special civil and statutory litigation', title_pa: null, chapter_from: 181, chapter_to: 190 },
  { phase_no: 20, title_en: 'Advanced advocacy and independent practice', title_pa: null, chapter_from: 191, chapter_to: 200 },
];

export function phaseMeta(phaseNo) {
  return PHASES.find((p) => p.phase_no === phaseNo) || null;
}

// The paywall rule (ARCHITECTURE.md §8 / README): Phase 1 is free;
// phases 2–20 need the one-time ₹999 unlock (product all-phases-2-20).
export function phaseIsFree(phaseNo) {
  return phaseNo === 1;
}
