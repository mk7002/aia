import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Project, ProjectDetail } from '@shared/types';
import { FridayError, throwIfAborted } from '../core/errors';
import type { Logger } from '../core/logger';
import type { DataPaths } from '../core/paths';
import { expandHome } from '../core/paths';
import type { ConversationRepo, ProjectRepo, TaskRepo } from '../db/repos';
import { BrainStore, slugify } from '../brain/brainStore';
import { parseMemoryFile } from '../brain/memoryFile';
import { isInside } from '../security/pathGuard';
import { detectProject, type Detection } from './detect';
import { languageOf, walkFiles } from './fileWalker';

export interface ProjectServiceDeps {
  repo: ProjectRepo;
  conversations: ConversationRepo;
  tasks: TaskRepo;
  store: BrainStore;
  paths: DataPaths;
  logger: Logger;
  settings: () => { workspace: { excludedNames: string[]; maxIndexedFiles: number } };
  workspaceDir: () => string;
  /** Called when the set of authorized project roots changes. */
  onRootsChanged: () => void;
  /** Re-index the memory/knowledge index after project knowledge files change. */
  onKnowledgeChanged: () => Promise<void>;
}

export class ProjectService {
  constructor(private readonly d: ProjectServiceDeps) {}

  list(): Project[] {
    return this.d.repo.list();
  }

  get(id: string): Project {
    return this.d.repo.get(id);
  }

  activePaths(): string[] {
    return this.d.repo.list().filter((p) => p.status === 'active').map((p) => p.path);
  }

  /** Brain-relative KNOWLEDGE.md path for a project. */
  knowledgeRel(project: Pick<Project, 'id' | 'name'>): string {
    return `${this.d.store.projectDirRel(this.slugFor(project))}/KNOWLEDGE.md`;
  }

  private slugFor(project: Pick<Project, 'id' | 'name'>): string {
    return `${slugify(project.name)}-${project.id.slice(-6).toLowerCase()}`;
  }

  private async validateDirectory(dir: string): Promise<string> {
    const abs = path.resolve(expandHome(dir));
    let real: string;
    try {
      real = await fs.realpath(abs);
    } catch {
      throw new FridayError('not_found', `Directory does not exist: ${dir}`);
    }
    const st = await fs.stat(real);
    if (!st.isDirectory()) throw new FridayError('validation', 'Project path must be a directory');
    if (real === '/' || real === os.homedir() || real === path.dirname(os.homedir())) {
      throw new FridayError('validation', 'Choose a specific project directory, not your home or root directory.');
    }
    const dataRoot = await fs.realpath(this.d.paths.root).catch(() => this.d.paths.root);
    const workspace = await fs.realpath(this.d.workspaceDir()).catch(() => this.d.workspaceDir());
    if (isInside(real, dataRoot) && !isInside(real, workspace)) throw new FridayError('permission', "FRIDAY's internal data directory cannot be a project.");
    return real;
  }

  /** Register an existing directory as a project (user action — authorizes the directory). */
  async addExisting(dir: string, name?: string, signal?: AbortSignal): Promise<Project> {
    const real = await this.validateDirectory(dir);
    const existing = this.d.repo.findByPath(real);
    if (existing) return existing;
    const det = await detectProject(real);
    const project = this.d.repo.create({
      name: name?.trim() || path.basename(real),
      description: det.description ?? '',
      path: real,
      technologies: det.technologies,
      buildCommands: det.buildCommands,
      testCommands: det.testCommands,
      createdByFriday: false,
    });
    await this.ensureKnowledge(project, det);
    this.d.onRootsChanged();
    this.d.logger.info('project', 'project.added', `Added project ${project.name}`, { path: real, technologies: det.technologies });
    return this.reindex(project.id, signal);
  }

  /** Create a new, empty project directory inside the workspace. Refuses non-empty existing directories. */
  async createInWorkspace(input: { name: string; directory?: string; description: string; technologies: string[] }): Promise<{ project: Project; created: boolean }> {
    const workspace = this.d.workspaceDir();
    await fs.mkdir(workspace, { recursive: true });
    const dirName = (input.directory ?? slugify(input.name)).trim();
    if (!dirName || dirName.includes('..') || path.isAbsolute(dirName)) throw new FridayError('validation', 'directory must be a relative name inside the workspace');
    const target = path.join(workspace, dirName);
    let created = false;
    try {
      const entries = await fs.readdir(target);
      const visible = entries.filter((e) => e !== '.DS_Store');
      if (visible.length) {
        throw new FridayError('conflict', `${target} already exists and is not empty (${visible.length} entries). FRIDAY will not overwrite an existing project.`, {
          suggestedAction: 'Choose a different directory name, or add the existing directory as a project and work in it explicitly.',
        });
      }
    } catch (err) {
      if (err instanceof FridayError) throw err;
      await fs.mkdir(target, { recursive: true });
      created = true;
    }
    const real = await fs.realpath(target);
    const existing = this.d.repo.findByPath(real);
    if (existing) return { project: existing, created };
    const project = this.d.repo.create({
      name: input.name,
      description: input.description,
      path: real,
      technologies: input.technologies,
      buildCommands: [],
      testCommands: [],
      createdByFriday: true,
    });
    await this.ensureKnowledge(project, null);
    this.d.onRootsChanged();
    this.d.logger.info('project', 'project.created', `Created project ${project.name}`, { path: real });
    return { project, created };
  }

  private async ensureKnowledge(project: Project, det: Detection | null): Promise<void> {
    const rel = await this.d.store.ensureProjectKnowledge(this.slugFor(project), { id: project.id, name: project.name, path: project.path });
    if (det && (det.technologies.length || det.manifests.length)) {
      const content = await this.d.store.read(rel);
      if (!parseMemoryFile(content).entries.length) {
        const lines = content.split('\n');
        const put = (section: string, items: string[]) => {
          const idx = lines.findIndex((l) => l.trim() === `## ${section}`);
          if (idx >= 0 && items.length) lines.splice(idx + 1, 0, '', ...items.map((i) => `- ${i}`));
        };
        put('Technologies', det.technologies.length ? [`Detected: ${det.technologies.join(', ')}`] : []);
        put('Important files', [...det.manifests.map((m) => `\`${m}\` (manifest)`), ...det.entryPoints.map((e) => `\`${e}\` (entry point)`)]);
        put('Build & test commands', [...det.buildCommands, ...det.testCommands].map((c) => `\`${c}\` (detected, not yet verified)`));
        await this.d.store.write(rel, lines.join('\n'));
      }
    }
    await this.d.onKnowledgeChanged();
  }

  async reindex(id: string, signal?: AbortSignal): Promise<Project> {
    const project = this.d.repo.get(id);
    const s = this.d.settings();
    const { entries, truncated } = await walkFiles(project.path, {
      excludedNames: [...s.workspace.excludedNames, ...project.excludes],
      maxFiles: s.workspace.maxIndexedFiles,
      signal,
    });
    throwIfAborted(signal);
    const files = entries.filter((e) => !e.isDirectory).map((e) => ({ relPath: e.relPath, size: e.size, mtimeMs: e.mtimeMs, language: languageOf(e.relPath) }));
    this.d.repo.replaceFiles(id, files);
    const det = await detectProject(project.path);
    const merged = this.d.repo.update(id, {
      technologies: Array.from(new Set([...project.technologies, ...det.technologies])),
      buildCommands: project.buildCommands.length ? project.buildCommands : det.buildCommands,
      testCommands: project.testCommands.length ? project.testCommands : det.testCommands,
    });
    this.d.logger.info('project', 'project.indexed', `Indexed ${files.length} files in ${project.name}${truncated ? ' (limit reached)' : ''}`, { truncated });
    return merged;
  }

  update(id: string, patch: Parameters<ProjectRepo['update']>[1]): Project {
    const p = this.d.repo.update(id, patch);
    if (patch.status) this.d.onRootsChanged();
    return p;
  }

  remove(id: string): void {
    const p = this.d.repo.get(id);
    this.d.repo.delete(id);
    this.d.onRootsChanged();
    this.d.logger.info('project', 'project.removed', `Removed project ${p.name} from FRIDAY (files on disk were not touched)`, { path: p.path });
  }

  touch(id: string): void {
    this.d.repo.touch(id);
  }

  async detail(id: string): Promise<ProjectDetail> {
    const project = this.d.repo.get(id);
    const knowledgePath = this.knowledgeRel(project);
    const knowledge = (await this.d.store.readOptional(knowledgePath)) ?? '';
    const knownIssues = parseMemoryFile(knowledge).entries.filter((e) => e.section.toLowerCase() === 'known issues').map((e) => e.text);
    return {
      project,
      knowledge,
      knowledgePath,
      conversations: this.d.conversations.list({ projectId: id, limit: 20 }),
      tasks: this.d.tasks.list({ projectId: id, limit: 20 }),
      knownIssues,
    };
  }

  /** Compact project context for the system prompt — references, not file contents. */
  async contextSummary(id: string): Promise<string> {
    const p = this.d.repo.get(id);
    const langs = this.d.repo.languageStats(id).slice(0, 6).map((l) => `${l.language} (${l.files})`).join(', ');
    return [
      `Active project: ${p.name}`,
      `Path: ${p.path}`,
      p.description ? `Description: ${p.description}` : '',
      p.technologies.length ? `Technologies: ${p.technologies.join(', ')}` : '',
      langs ? `Indexed files by language: ${langs} (total ${p.fileCount})` : '',
      p.buildCommands.length ? `Build commands: ${p.buildCommands.join(' | ')}` : '',
      p.testCommands.length ? `Test commands: ${p.testCommands.join(' | ')}` : '',
      `Project knowledge file: brain/${this.knowledgeRel(p)} (record discoveries with project_note)`,
    ]
      .filter(Boolean)
      .join('\n');
  }
}
