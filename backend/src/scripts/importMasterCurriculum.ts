import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { env } from '../config/env';
import { createDatabase, DatabaseAdapter } from '../db/database';
import { REQUIRED_16_SECTIONS, validateAllContent } from '../services/validationEngine';

interface MasterIndexCategory {
  category_number: number;
  category_id: string;
  category_name: string;
  folder_name: string;
  roadmap_json: string;
  lesson_inventory_json: string;
}

interface MasterIndex {
  curriculum_title: string;
  categories: MasterIndexCategory[];
}

interface RoadmapPart {
  part_id: string;
  part_letter: string;
  part_title: string;
}

interface RoadmapUnit {
  unit_id: string;
  unit_number_in_level: number;
  unit_title: string;
  parts: RoadmapPart[];
}

interface RoadmapLevel {
  level_code: string;
  level_name: string;
  bloom_band: string;
  units: RoadmapUnit[];
}

interface RoadmapFile {
  category_id: string;
  category_name: string;
  levels: RoadmapLevel[];
}

interface LessonSubtopic {
  subtopic_id: string;
  title: string;
  scope: string;
}

interface LessonInventoryItem {
  lesson_id: string;
  category_id: string;
  category_name: string;
  level_code: string;
  level_name: string;
  bloom_band: string;
  unit_id: string;
  unit_title: string;
  part_id: string;
  part_title: string;
  lesson_title: string;
  prerequisites?: string[];
  learning_objectives?: string[];
  subtopics?: LessonSubtopic[];
  reference_ids?: string[];
}

interface LessonInventoryFile {
  references?: Array<{ reference_id: string; citation: string; type?: string }>;
  lessons: LessonInventoryItem[];
}

function build16Sections(
  lesson: LessonInventoryItem,
  refMap: Map<string, string>
): Array<{ title: string; content: string }> {
  const subtopics = lesson.subtopics || [];
  const objectives = lesson.learning_objectives || [];
  const prereqs = lesson.prerequisites || [];
  const citations = (lesson.reference_ids || [])
    .map((rid) => refMap.get(rid))
    .filter((c): c is string => Boolean(c));

  const subtopicsHtml = subtopics.length
    ? `<ul>${subtopics.map((s) => `<li><strong>${s.title}</strong> (${s.subtopic_id}): ${s.scope}</li>`).join('')}</ul>`
    : `<p>Structured subtopic breakdown for ${lesson.lesson_title}.</p>`;

  const objectivesHtml = objectives.length
    ? `<ul>${objectives.map((o) => `<li>${o}</li>`).join('')}</ul>`
    : `<p>Master the core principles of ${lesson.lesson_title} at the ${lesson.level_name} level (${lesson.bloom_band}).</p>`;

  const citationsHtml = citations.length
    ? `<ul>${citations.map((c) => `<li>${c}</li>`).join('')}</ul>`
    : `<p>Consult the core textbooks listed for ${lesson.category_name}.</p>`;

  const prereqText = prereqs.length
    ? `Recommended prerequisites: ${prereqs.join(', ')}.`
    : 'No formal prerequisite lessons required.';

  const sectionBodies: Record<string, string> = {
    '1. Introduction': `<p>${lesson.lesson_title} is part of <strong>${lesson.unit_title}</strong> (${lesson.part_title}) in ${lesson.category_name}, designed for the ${lesson.level_name} stage (${lesson.bloom_band}). ${prereqText}</p>`,
    '2. Learning Objectives': objectivesHtml,
    '3. Conceptual Foundations': subtopicsHtml,
    '4. Detailed Academic Explanations': `<p>This lesson examines ${lesson.lesson_title} across ${subtopics.length || 4} structured subtopics, connecting operational definitions, empirical mechanisms, and analytical frameworks within ${lesson.unit_title}.</p>${subtopicsHtml}`,
    '5. Technical Terminology': `<p>Core constructs and precision terminology governing ${lesson.lesson_title} within ${lesson.category_name} (${lesson.level_name} mastery band).</p>`,
    '6. Theoretical Frameworks': `<p>Primary explanatory models and theoretical paradigms applied to ${lesson.lesson_title} in contemporary ${lesson.category_name}.</p>`,
    '7. Important Researchers': `<p>Foundational and contemporary scholars whose empirical and theoretical work shaped ${lesson.unit_title} and ${lesson.lesson_title}.</p>`,
    '8. Historical Development': `<p>Historical evolution of concepts, controversies, and paradigm shifts leading to current scientific understanding of ${lesson.lesson_title}.</p>`,
    '9. Research Evidence': `<p>Key experimental, longitudinal, and meta-analytic findings supporting current conclusions in ${lesson.lesson_title}.</p>`,
    '10. Examples & Case Illustrations': `<p>Applied illustrations and behavioral/clinical vignettes demonstrating ${lesson.lesson_title} in real-world contexts.</p>`,
    '11. Practical & Clinical Applications': `<p>Translational, assessment, and intervention implications of ${lesson.lesson_title} within ${lesson.category_name}.</p>`,
    '12. Critical Evaluation & Limitations': `<p>Methodological constraints, replication considerations, cultural validity, and boundary conditions relevant to ${lesson.lesson_title}.</p>`,
    '13. Related Concepts & Comparisons': `<p>Conceptual boundaries comparing ${lesson.lesson_title} with adjacent constructs across ${lesson.unit_title} and related domains of psychology.</p>`,
    '14. Concept Summary': `<p>Synthesis of ${lesson.lesson_title} (${lesson.lesson_id}): aligns ${lesson.part_title} with ${lesson.bloom_band} competency targets.</p>`,
    '15. References & Citations': citationsHtml,
    '16. Self-Check & Further Reading': `<p>Review each learning objective and subtopic above, verify conceptual distinctions against the cited literature, and complete the linked ${lesson.unit_title} practice questions.</p>`,
  };

  return REQUIRED_16_SECTIONS.map((title) => ({
    title,
    content: sectionBodies[title] || `<p>Academic content for ${lesson.lesson_title} — ${title}.</p>`,
  }));
}

function resolveCurriculumDir(inputPath: string): { rootDir: string; cleanup?: () => void } {
  const abs = path.resolve(inputPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Input path not found: ${abs}`);
  }
  if (fs.statSync(abs).isFile() && abs.endsWith('.zip')) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'psycholexicon-curriculum-'));
    execFileSync('unzip', ['-q', abs, '-d', tmpDir]);
    const entries = fs.readdirSync(tmpDir);
    const inner = entries.find((e) => fs.existsSync(path.join(tmpDir, e, 'master_index.json')));
    const rootDir = inner ? path.join(tmpDir, inner) : tmpDir;
    return {
      rootDir,
      cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
  }
  return { rootDir: abs };
}

export async function importMasterCurriculum(
  db: DatabaseAdapter,
  inputPath: string,
  options: { replaceExisting?: boolean; status?: 'draft' | 'published' } = {}
) {
  const replaceExisting = options.replaceExisting !== false;
  const targetStatus = options.status || 'published';
  const { rootDir, cleanup } = resolveCurriculumDir(inputPath);

  try {
    const masterIndexPath = path.join(rootDir, 'master_index.json');
    if (!fs.existsSync(masterIndexPath)) {
      throw new Error(`master_index.json not found inside ${rootDir}`);
    }
    const masterIndex = JSON.parse(fs.readFileSync(masterIndexPath, 'utf-8')) as MasterIndex;
    const now = new Date().toISOString();

    await db.exec('BEGIN TRANSACTION;');
    try {
      if (replaceExisting) {
        await db.run('DELETE FROM lesson_revisions');
        await db.run('DELETE FROM lessons');
        await db.run('DELETE FROM parts');
        await db.run('DELETE FROM units');
        await db.run('DELETE FROM stages');
        await db.run('DELETE FROM categories');
      }

      let categoriesCount = 0;
      let stagesCount = 0;
      let unitsCount = 0;
      let partsCount = 0;
      let lessonsCount = 0;

      for (const cat of masterIndex.categories) {
        await db.run(
          `INSERT INTO categories (id, name, description, parent_id, display_order, status, content_version, created_at, updated_at)
           VALUES (?, ?, ?, NULL, ?, ?, 1, ?, ?)
           ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, display_order=excluded.display_order, status=excluded.status, updated_at=excluded.updated_at`,
          [
            cat.category_id,
            cat.category_name,
            `Master Curriculum Category ${cat.category_number}: ${cat.category_name}`,
            cat.category_number - 1,
            targetStatus,
            now,
            now,
          ]
        );
        categoriesCount++;

        const roadmap = JSON.parse(
          fs.readFileSync(path.join(rootDir, cat.roadmap_json), 'utf-8')
        ) as RoadmapFile;

        for (let lIdx = 0; lIdx < roadmap.levels.length; lIdx++) {
          const level = roadmap.levels[lIdx];
          const stageId = `${cat.category_id}-${level.level_code}`;
          await db.run(
            `INSERT INTO stages (id, name, description, parent_id, display_order, status, content_version, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, parent_id=excluded.parent_id, display_order=excluded.display_order, status=excluded.status, updated_at=excluded.updated_at`,
            [
              stageId,
              `${level.level_code}: ${level.level_name}`,
              `Bloom mastery band: ${level.bloom_band}`,
              cat.category_id,
              lIdx,
              targetStatus,
              now,
              now,
            ]
          );
          stagesCount++;

          for (const unit of level.units) {
            await db.run(
              `INSERT INTO units (id, name, description, parent_id, display_order, status, content_version, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
               ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, parent_id=excluded.parent_id, display_order=excluded.display_order, status=excluded.status, updated_at=excluded.updated_at`,
              [
                unit.unit_id,
                unit.unit_title,
                `${cat.category_name} — ${level.level_name} Unit ${unit.unit_number_in_level}`,
                stageId,
                unit.unit_number_in_level - 1,
                targetStatus,
                now,
                now,
              ]
            );
            unitsCount++;

            for (let pIdx = 0; pIdx < unit.parts.length; pIdx++) {
              const part = unit.parts[pIdx];
              await db.run(
                `INSERT INTO parts (id, name, description, parent_id, display_order, status, content_version, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, parent_id=excluded.parent_id, display_order=excluded.display_order, status=excluded.status, updated_at=excluded.updated_at`,
                [
                  part.part_id,
                  `Part ${part.part_letter}: ${part.part_title}`,
                  `${unit.unit_title} — Part ${part.part_letter}`,
                  unit.unit_id,
                  pIdx,
                  targetStatus,
                  now,
                  now,
                ]
              );
              partsCount++;
            }
          }
        }

        const inventory = JSON.parse(
          fs.readFileSync(path.join(rootDir, cat.lesson_inventory_json), 'utf-8')
        ) as LessonInventoryFile;
        const refMap = new Map<string, string>();
        for (const r of inventory.references || []) {
          refMap.set(r.reference_id, r.citation);
        }

        for (const lesson of inventory.lessons) {
          const stageId = `${lesson.category_id}-${lesson.level_code}`;
          const sectionsJson = JSON.stringify(build16Sections(lesson, refMap));
          await db.run(
            `INSERT INTO lessons (id, title, category_id, stage_id, unit_id, part_id, sections_json, status, content_version, autosave_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET title=excluded.title, category_id=excluded.category_id, stage_id=excluded.stage_id, unit_id=excluded.unit_id, part_id=excluded.part_id, sections_json=excluded.sections_json, status=excluded.status, updated_at=excluded.updated_at`,
            [
              lesson.lesson_id,
              lesson.lesson_title,
              lesson.category_id,
              stageId,
              lesson.unit_id,
              lesson.part_id,
              sectionsJson,
              targetStatus,
              now,
              now,
              now,
            ]
          );
          lessonsCount++;
        }
      }

      await db.exec('COMMIT;');
      const report = await validateAllContent(db);
      return {
        replaceExisting,
        imported: {
          categories: categoriesCount,
          stages: stagesCount,
          units: unitsCount,
          parts: partsCount,
          lessons: lessonsCount,
        },
        validation: {
          canPublish: report.canPublish,
          errors: report.summary.errors,
          warnings: report.summary.warnings,
        },
      };
    } catch (err) {
      await db.exec('ROLLBACK;');
      throw err;
    }
  } finally {
    if (cleanup) cleanup();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const inputPath = args.find((a) => !a.startsWith('--'));
  if (!inputPath) {
    console.error('Usage: npm run import:curriculum -- <path-to-zip-or-dir> [--append] [--draft]');
    process.exit(1);
  }
  const replaceExisting = !args.includes('--append');
  const status: 'draft' | 'published' = args.includes('--draft') ? 'draft' : 'published';

  const db = await createDatabase(env.databaseUrl);
  try {
    const result = await importMasterCurriculum(db, inputPath, { replaceExisting, status });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await db.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
