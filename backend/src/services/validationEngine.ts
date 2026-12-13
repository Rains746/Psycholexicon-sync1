import { DatabaseAdapter } from '../db/database';

export type ValidationSeverity = 'ERROR' | 'WARNING' | 'INFO';

export interface ValidationIssue {
  code: string;
  severity: ValidationSeverity;
  entityType: 'category' | 'stage' | 'unit' | 'part' | 'lesson' | 'question' | 'game' | 'release';
  entityId: string;
  message: string;
  field?: string;
}

export interface ValidationReport {
  checkedAt: string;
  canPublish: boolean;
  summary: {
    errors: number;
    warnings: number;
    info: number;
    total: number;
  };
  issues: ValidationIssue[];
}

export const REQUIRED_16_SECTIONS = [
  '1. Introduction',
  '2. Learning Objectives',
  '3. Conceptual Foundations',
  '4. Detailed Academic Explanations',
  '5. Technical Terminology',
  '6. Theoretical Frameworks',
  '7. Important Researchers',
  '8. Historical Development',
  '9. Research Evidence',
  '10. Examples & Case Illustrations',
  '11. Practical & Clinical Applications',
  '12. Critical Evaluation & Limitations',
  '13. Related Concepts & Comparisons',
  '14. Concept Summary',
  '15. References & Citations',
  '16. Self-Check & Further Reading',
] as const;

export const ALLOWED_QUESTION_TYPES = [
  'MCQ',
  'MULTI_SELECT',
  'TRUE_FALSE',
  'MATCHING',
  'FILL_BLANK',
  'SCENARIO',
  'APPLICATION',
] as const;

const SEMVER_RE = /^\d+\.\d+\.\d+$/;

export function validateLessonSections(
  lessonId: string,
  sectionsRaw: unknown
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!Array.isArray(sectionsRaw)) {
    issues.push({
      code: 'LESSON_SECTIONS_INVALID_FORMAT',
      severity: 'ERROR',
      entityType: 'lesson',
      entityId: lessonId,
      field: 'sections',
      message: 'Lesson sections must be a valid JSON array.',
    });
    return issues;
  }

  if (sectionsRaw.length !== 16) {
    issues.push({
      code: 'LESSON_INVALID_16_SECTION_COUNT',
      severity: 'ERROR',
      entityType: 'lesson',
      entityId: lessonId,
      field: 'sections',
      message: `Lesson must contain all 16 required Psycholexicon sections (found ${sectionsRaw.length}).`,
    });
  }

  sectionsRaw.forEach((sec, idx) => {
    const s = sec as { title?: unknown; content?: unknown; html?: unknown; references?: unknown; images?: unknown };
    const title = String(s?.title || '').trim();
    const content = String(s?.content ?? s?.html ?? '').trim();
    const plain = content.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

    if (!title) {
      issues.push({
        code: 'LESSON_SECTION_MISSING_HEADING',
        severity: 'ERROR',
        entityType: 'lesson',
        entityId: lessonId,
        field: `sections[${idx}].title`,
        message: `Section ${idx + 1} is missing a heading.`,
      });
    }
    if (plain.length < 15) {
      issues.push({
        code: 'LESSON_SECTION_EMPTY',
        severity: 'ERROR',
        entityType: 'lesson',
        entityId: lessonId,
        field: `sections[${idx}].content`,
        message: `Section ${idx + 1} ("${title || 'Untitled'}") is empty or too short (minimum 15 characters).`,
      });
    }
    if (/<script\b|javascript:/i.test(content)) {
      issues.push({
        code: 'LESSON_UNSAFE_FORMAT',
        severity: 'ERROR',
        entityType: 'lesson',
        entityId: lessonId,
        field: `sections[${idx}].content`,
        message: `Section ${idx + 1} contains disallowed script or javascript: markup.`,
      });
    }
  });

  return issues;
}

export function validateQuestionRecord(
  q: {
    id: string;
    category_id: string;
    unit_id: string;
    part_id: string;
    question_type: string;
    question_text: string;
    options_json: string;
    correct_answer_json: string;
    explanation: string;
    source_reference: string;
  },
  validCatIds: Set<string>,
  validUnitIds: Set<string>,
  validPartIds: Set<string>
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (!q.id?.trim()) {
    issues.push({ code: 'QUESTION_MISSING_ID', severity: 'ERROR', entityType: 'question', entityId: '(missing)', message: 'Question is missing a permanent ID.' });
  }
  if (!validCatIds.has(q.category_id)) {
    issues.push({ code: 'QUESTION_INVALID_CATEGORY', severity: 'ERROR', entityType: 'question', entityId: q.id, field: 'category_id', message: `Question references unknown category "${q.category_id}".` });
  }
  if (!validUnitIds.has(q.unit_id)) {
    issues.push({ code: 'QUESTION_INVALID_UNIT', severity: 'ERROR', entityType: 'question', entityId: q.id, field: 'unit_id', message: `Question references unknown unit "${q.unit_id}".` });
  }
  if (!validPartIds.has(q.part_id)) {
    issues.push({ code: 'QUESTION_INVALID_PART', severity: 'ERROR', entityType: 'question', entityId: q.id, field: 'part_id', message: `Question references unknown part "${q.part_id}".` });
  }
  if (!String(q.question_text || '').trim()) {
    issues.push({ code: 'QUESTION_EMPTY_TEXT', severity: 'ERROR', entityType: 'question', entityId: q.id, field: 'question_text', message: 'Question text cannot be empty.' });
  }
  if (!String(q.explanation || '').trim()) {
    issues.push({ code: 'QUESTION_MISSING_EXPLANATION', severity: 'ERROR', entityType: 'question', entityId: q.id, field: 'explanation', message: 'Question must include an answer explanation.' });
  }
  if (!String(q.source_reference || '').trim()) {
    issues.push({ code: 'QUESTION_MISSING_REFERENCE', severity: 'WARNING', entityType: 'question', entityId: q.id, field: 'source_reference', message: 'Question has no source or textbook reference.' });
  }

  let options: unknown;
  let answer: unknown;
  try { options = JSON.parse(q.options_json); } catch { options = null; }
  try { answer = JSON.parse(q.correct_answer_json); } catch { answer = null; }

  const qType = q.question_type;
  if (!(ALLOWED_QUESTION_TYPES as readonly string[]).includes(qType)) {
    issues.push({ code: 'QUESTION_UNSUPPORTED_TYPE', severity: 'ERROR', entityType: 'question', entityId: q.id, field: 'question_type', message: `Unsupported question type "${qType}".` });
    return issues;
  }

  if (qType === 'MCQ' || qType === 'SCENARIO' || qType === 'APPLICATION') {
    if (!Array.isArray(options) || options.length < 2) {
      issues.push({ code: 'QUESTION_INVALID_OPTIONS', severity: 'ERROR', entityType: 'question', entityId: q.id, field: 'options', message: `${qType} requires at least 2 answer options.` });
    } else if (typeof answer !== 'number' || answer < 0 || answer >= options.length) {
      issues.push({ code: 'QUESTION_INVALID_ANSWER_KEY', severity: 'ERROR', entityType: 'question', entityId: q.id, field: 'correct_answer', message: `${qType} correct answer index (${String(answer)}) is out of range.` });
    }
  } else if (qType === 'MULTI_SELECT') {
    if (!Array.isArray(options) || options.length < 2) {
      issues.push({ code: 'QUESTION_INVALID_OPTIONS', severity: 'ERROR', entityType: 'question', entityId: q.id, field: 'options', message: 'MULTI_SELECT requires at least 2 options.' });
    } else if (!Array.isArray(answer) || answer.length === 0 || !answer.every((idx) => typeof idx === 'number' && idx >= 0 && idx < options.length)) {
      issues.push({ code: 'QUESTION_INVALID_ANSWER_KEY', severity: 'ERROR', entityType: 'question', entityId: q.id, field: 'correct_answer', message: 'MULTI_SELECT correct answer must be a non-empty array of valid option indices.' });
    }
  } else if (qType === 'TRUE_FALSE') {
    if (typeof answer !== 'boolean') {
      issues.push({ code: 'QUESTION_INVALID_ANSWER_KEY', severity: 'ERROR', entityType: 'question', entityId: q.id, field: 'correct_answer', message: 'TRUE_FALSE correct answer must be boolean (true or false).' });
    }
  } else if (qType === 'FILL_BLANK') {
    const validStr = typeof answer === 'string' && answer.trim().length > 0;
    const validArr = Array.isArray(answer) && answer.length > 0 && answer.every((a) => typeof a === 'string' && a.trim().length > 0);
    if (!validStr && !validArr) {
      issues.push({ code: 'QUESTION_INVALID_ANSWER_KEY', severity: 'ERROR', entityType: 'question', entityId: q.id, field: 'correct_answer', message: 'FILL_BLANK requires a non-empty string or array of accepted strings.' });
    }
  } else if (qType === 'MATCHING') {
    if (!Array.isArray(options) || options.length < 2 || typeof answer !== 'object' || answer === null || Object.keys(answer as object).length < 2) {
      issues.push({ code: 'QUESTION_INVALID_MATCHING', severity: 'ERROR', entityType: 'question', entityId: q.id, field: 'correct_answer', message: 'MATCHING requires at least 2 pairs in options and a key-value mapping in correct_answer.' });
    }
  }

  return issues;
}

export async function validateAllContent(db: DatabaseAdapter): Promise<ValidationReport> {
  const issues: ValidationIssue[] = [];

  const categories = await db.all<{ id: string; name: string; status: string; content_version: number }>('SELECT * FROM categories WHERE status != ?', ['archived']);
  const stages = await db.all<{ id: string; name: string; parent_id: string; status: string }>('SELECT * FROM stages WHERE status != ?', ['archived']);
  const units = await db.all<{ id: string; name: string; parent_id: string; status: string }>('SELECT * FROM units WHERE status != ?', ['archived']);
  const parts = await db.all<{ id: string; name: string; parent_id: string; status: string }>('SELECT * FROM parts WHERE status != ?', ['archived']);
  const lessons = await db.all<{ id: string; title: string; category_id: string; stage_id: string; unit_id: string; part_id: string; sections_json: string; status: string }>('SELECT * FROM lessons WHERE status != ?', ['archived']);
  const questions = await db.all<{
    id: string; category_id: string; unit_id: string; part_id: string; question_type: string;
    question_text: string; options_json: string; correct_answer_json: string; explanation: string; source_reference: string; status: string;
  }>('SELECT * FROM questions WHERE status != ?', ['archived']);
  const games = await db.all<{
    id: string; game_mode: string; enabled: number; min_app_version: string;
    category_ids_json: string; allowed_question_types_json: string; mapped_question_ids_json: string;
  }>('SELECT * FROM game_configs');

  const catIds = new Set(categories.map((c) => c.id));
  const stageIds = new Set(stages.map((s) => s.id));
  const unitIds = new Set(units.map((u) => u.id));
  const partIds = new Set(parts.map((p) => p.id));
  const questionMap = new Map(questions.map((q) => [q.id, q]));

  // Duplicate ID guard across global curriculum namespace
  const seenGlobal = new Set<string>();
  for (const [type, rows] of [['category', categories], ['stage', stages], ['unit', units], ['part', parts]] as const) {
    for (const r of rows) {
      if (!r.id?.trim()) {
        issues.push({ code: 'MISSING_ID', severity: 'ERROR', entityType: type, entityId: '(missing)', message: `${type} is missing an ID.` });
      } else if (seenGlobal.has(r.id)) {
        issues.push({ code: 'DUPLICATE_ID', severity: 'ERROR', entityType: type, entityId: r.id, message: `Duplicate curriculum ID "${r.id}".` });
      } else {
        seenGlobal.add(r.id);
      }
    }
  }

  // Parent-child relationship checks
  for (const s of stages) {
    if (!catIds.has(s.parent_id)) {
      issues.push({ code: 'BROKEN_STAGE_PARENT', severity: 'ERROR', entityType: 'stage', entityId: s.id, field: 'parent_id', message: `Stage "${s.name}" references missing category "${s.parent_id}".` });
    }
  }
  for (const u of units) {
    if (!stageIds.has(u.parent_id)) {
      issues.push({ code: 'BROKEN_UNIT_PARENT', severity: 'ERROR', entityType: 'unit', entityId: u.id, field: 'parent_id', message: `Unit "${u.name}" references missing stage "${u.parent_id}".` });
    }
  }
  for (const p of parts) {
    if (!unitIds.has(p.parent_id)) {
      issues.push({ code: 'BROKEN_PART_PARENT', severity: 'ERROR', entityType: 'part', entityId: p.id, field: 'parent_id', message: `Part "${p.name}" references missing unit "${p.parent_id}".` });
    }
  }

  // Lessons validation
  const lessonByPart = new Map<string, string>();
  for (const l of lessons) {
    if (!catIds.has(l.category_id) || !stageIds.has(l.stage_id) || !unitIds.has(l.unit_id) || !partIds.has(l.part_id)) {
      issues.push({ code: 'LESSON_BROKEN_HIERARCHY', severity: 'ERROR', entityType: 'lesson', entityId: l.id, message: `Lesson "${l.title}" has broken curriculum linkage.` });
    }
    lessonByPart.set(l.part_id, l.id);
    let parsedSections: unknown = null;
    try { parsedSections = JSON.parse(l.sections_json); } catch { parsedSections = null; }
    issues.push(...validateLessonSections(l.id, parsedSections));
  }

  // Missing lessons for parts
  for (const p of parts) {
    if (!lessonByPart.has(p.id)) {
      issues.push({
        code: 'PART_MISSING_LESSON',
        severity: p.status === 'published' ? 'ERROR' : 'WARNING',
        entityType: 'part',
        entityId: p.id,
        message: `Part "${p.name}" has no associated lesson.`,
      });
    }
  }

  // Questions validation
  for (const q of questions) {
    issues.push(...validateQuestionRecord(q, catIds, unitIds, partIds));
  }

  // Game configs validation
  for (const g of games) {
    if (!SEMVER_RE.test(g.min_app_version || '')) {
      issues.push({ code: 'GAME_INVALID_MIN_APP_VERSION', severity: 'ERROR', entityType: 'game', entityId: g.id, field: 'min_app_version', message: `Game "${g.game_mode}" has invalid min_app_version "${g.min_app_version}".` });
    }
    let gCats: string[] = [];
    let gTypes: string[] = [];
    let gQids: string[] = [];
    try { gCats = JSON.parse(g.category_ids_json); } catch { gCats = []; }
    try { gTypes = JSON.parse(g.allowed_question_types_json); } catch { gTypes = []; }
    try { gQids = JSON.parse(g.mapped_question_ids_json); } catch { gQids = []; }

    for (const cid of gCats) {
      if (!catIds.has(cid)) {
        issues.push({ code: 'GAME_UNKNOWN_CATEGORY', severity: 'ERROR', entityType: 'game', entityId: g.id, message: `Game "${g.game_mode}" maps unknown category "${cid}".` });
      }
    }
    for (const qid of gQids) {
      const q = questionMap.get(qid);
      if (!q) {
        issues.push({ code: 'GAME_UNKNOWN_QUESTION', severity: 'ERROR', entityType: 'game', entityId: g.id, message: `Game "${g.game_mode}" maps missing question "${qid}".` });
      } else {
        if (gTypes.length > 0 && !gTypes.includes(q.question_type)) {
          issues.push({ code: 'GAME_DISALLOWED_QUESTION_TYPE', severity: 'ERROR', entityType: 'game', entityId: g.id, message: `Game "${g.game_mode}" maps question "${qid}" of disallowed type "${q.question_type}".` });
        }
        if (gCats.length > 0 && !gCats.includes(q.category_id)) {
          issues.push({ code: 'GAME_IRRELEVANT_QUESTION_CATEGORY', severity: 'ERROR', entityType: 'game', entityId: g.id, message: `Game "${g.game_mode}" maps question "${qid}" outside its configured categories.` });
        }
      }
    }
  }

  if (categories.length === 0) {
    issues.push({ code: 'EMPTY_CURRICULUM', severity: 'INFO', entityType: 'release', entityId: 'system', message: 'No active categories exist yet.' });
  }

  const errors = issues.filter((i) => i.severity === 'ERROR').length;
  const warnings = issues.filter((i) => i.severity === 'WARNING').length;
  const info = issues.filter((i) => i.severity === 'INFO').length;

  return {
    checkedAt: new Date().toISOString(),
    canPublish: errors === 0,
    summary: { errors, warnings, info, total: issues.length },
    issues,
  };
}
