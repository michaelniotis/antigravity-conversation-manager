import fs from 'node:fs';
import path from 'node:path';
import type {
  InstalledSkillEntry,
  PluginConfig,
  VaultSkillItem,
  VaultSkillsOverview,
} from '../../shared/types.js';
import { type GeminiPaths, getDriveUsages, isPathInside, safeDirSize } from '../paths.js';
import type { PluginStateStore } from '../state.js';

interface SkillshareManifest {
  managed?: Record<string, string>;
}

function parseSkillFrontmatter(skillMdPath: string): { name?: string; description: string } {
  try {
    const raw = fs.readFileSync(skillMdPath, 'utf8');
    const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!match) {
      return { description: raw.trim().slice(0, 140) };
    }
    const yaml = match[1];
    const nameMatch = yaml.match(/^name:\s*(.+)$/m);
    const descMatch = yaml.match(/^description:\s*(.+)$/m);
    return {
      name: nameMatch ? nameMatch[1].trim().replace(/^["']|["']$/g, '') : undefined,
      description: descMatch
        ? descMatch[1].trim().replace(/^["']|["']$/g, '')
        : 'Skill instructions available in SKILL.md',
    };
  } catch {
    return { description: '' };
  }
}

function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const srcChild = path.join(src, entry.name);
    const destChild = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcChild, destChild);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcChild, destChild);
    }
  }
}

function removeJunctionSafe(linkPath: string): void {
  const st = fs.lstatSync(linkPath);
  if (!st.isSymbolicLink()) {
    throw new Error(`Refusing to unlink non-symlink path: ${linkPath}`);
  }
  try {
    fs.unlinkSync(linkPath);
  } catch {
    fs.rmdirSync(linkPath);
  }
}

export class VaultSymlinksService {
  constructor(
    private readonly paths: GeminiPaths,
    private readonly state: PluginStateStore,
  ) {}

  getVaultSubdirs(vaultRoot: string = this.state.getConfig().vaultRoot) {
    return {
      root: vaultRoot,
      skills: path.join(vaultRoot, 'skills'),
      scripts: path.join(vaultRoot, 'scripts'),
      artifacts: path.join(vaultRoot, 'artifacts'),
    };
  }

  ensureVaultDirs(vaultRoot?: string): void {
    const dirs = this.getVaultSubdirs(vaultRoot);
    fs.mkdirSync(dirs.skills, { recursive: true });
    fs.mkdirSync(dirs.scripts, { recursive: true });
    fs.mkdirSync(dirs.artifacts, { recursive: true });
  }

  setConfig(patch: Partial<PluginConfig>): PluginConfig {
    const next = this.state.saveConfig(patch);
    if (patch.vaultRoot) {
      this.ensureVaultDirs(next.vaultRoot);
    }
    return next;
  }

  private readSkillshareManaged(skillsDir: string): Set<string> {
    const manifestPath = path.join(skillsDir, '.skillshare-manifest.json');
    if (!fs.existsSync(manifestPath)) return new Set();
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as SkillshareManifest;
      return new Set(Object.keys(parsed.managed ?? {}));
    } catch {
      return new Set();
    }
  }

  scanSkillsDir(
    skillsDir: string,
    scope: 'global' | 'workspace',
    vaultSkillsRoot: string,
  ): InstalledSkillEntry[] {
    if (!fs.existsSync(skillsDir)) return [];
    const skillshareSet = this.readSkillshareManaged(skillsDir);
    const entries: InstalledSkillEntry[] = [];

    for (const dirent of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (dirent.name.startsWith('.')) continue;
      const fullPath = path.join(skillsDir, dirent.name);
      let lstat: fs.Stats;
      try {
        lstat = fs.lstatSync(fullPath);
      } catch {
        continue;
      }

      if (lstat.isSymbolicLink()) {
        let targetRaw: string | null = null;
        let targetResolved: string | null = null;
        let targetExists = false;
        try {
          targetRaw = fs.readlinkSync(fullPath);
          targetResolved = path.resolve(path.dirname(fullPath), targetRaw);
          targetExists = fs.existsSync(targetResolved);
        } catch {
          targetExists = false;
        }

        const isSkillshare =
          skillshareSet.has(dirent.name) ||
          Boolean(targetResolved && targetResolved.toLowerCase().includes(`${path.sep}skillshare${path.sep}`));
        const isVault = Boolean(
          targetResolved && isPathInside(vaultSkillsRoot, targetResolved),
        );

        const kind: InstalledSkillEntry['kind'] = isVault
          ? 'vault_junction'
          : isSkillshare
            ? 'skillshare_junction'
            : 'external_junction';

        const protectedFlag = !isVault;
        const protectionReason = isSkillshare
          ? 'Managed by skillshare (.skillshare-manifest.json)'
          : !isVault
            ? 'External symlink/junction outside HDD Vault'
            : null;

        const hasSkillMd = targetExists && fs.existsSync(path.join(fullPath, 'SKILL.md'));
        entries.push({
          name: dirent.name,
          scope,
          scopePath: skillsDir,
          fullPath,
          kind,
          targetPath: targetResolved || targetRaw,
          targetExists,
          hasSkillMd,
          protected: protectedFlag,
          protectionReason,
          bytes: 0,
        });
      } else if (lstat.isDirectory()) {
        const sizeInfo = safeDirSize(fullPath);
        entries.push({
          name: dirent.name,
          scope,
          scopePath: skillsDir,
          fullPath,
          kind: 'local_dir',
          targetPath: null,
          targetExists: true,
          hasSkillMd: fs.existsSync(path.join(fullPath, 'SKILL.md')),
          protected: true,
          protectionReason: 'Local unmanaged skill directory (use Adopt to Vault before linking)',
          bytes: sizeInfo.bytes,
        });
      }
    }

    return entries.sort((a, b) => a.name.localeCompare(b.name));
  }

  async getOverview(workspacePath?: string | null): Promise<VaultSkillsOverview> {
    const config = this.state.getConfig();
    const dirs = this.getVaultSubdirs(config.vaultRoot);
    const vaultExists = fs.existsSync(config.vaultRoot);
    const drives = await getDriveUsages();
    const vaultDrive =
      drives.find((d) => config.vaultRoot.toUpperCase().startsWith(d.letter.toUpperCase())) ?? null;

    const globalSkills = this.scanSkillsDir(this.paths.globalSkillsDir, 'global', dirs.skills);
    const selectedWorkspace = workspacePath?.trim() || config.workspaceBookmarks[0] || null;
    const workspaceSkillsDir = selectedWorkspace
      ? path.join(selectedWorkspace, '.agents', 'skills')
      : null;
    const workspaceSkills = workspaceSkillsDir
      ? this.scanSkillsDir(workspaceSkillsDir, 'workspace', dirs.skills)
      : [];

    const vaultSkills: VaultSkillItem[] = [];
    if (fs.existsSync(dirs.skills)) {
      for (const entry of fs.readdirSync(dirs.skills, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const skillPath = path.join(dirs.skills, entry.name);
        const skillMd = path.join(skillPath, 'SKILL.md');
        const hasSkillMd = fs.existsSync(skillMd);
        const meta = hasSkillMd ? parseSkillFrontmatter(skillMd) : { description: 'Missing SKILL.md' };
        const sizeInfo = safeDirSize(skillPath);

        const linkedGlobal = globalSkills.some(
          (g) => g.kind === 'vault_junction' && g.name.toLowerCase() === entry.name.toLowerCase(),
        );
        const linkedWorkspaces = this.state
          .getLinksIndex()
          .filter(
            (rec) =>
              rec.scope === 'workspace' &&
              rec.name.toLowerCase() === entry.name.toLowerCase() &&
              fs.existsSync(rec.linkPath),
          )
          .map((rec) => rec.scopePath);

        vaultSkills.push({
          name: entry.name,
          vaultPath: skillPath,
          hasSkillMd,
          description: meta.description,
          bytes: sizeInfo.bytes,
          linkedGlobal,
          linkedWorkspaces,
        });
      }
    }

    return {
      config,
      vaultExists,
      vaultDrive,
      vaultSkills: vaultSkills.sort((a, b) => a.name.localeCompare(b.name)),
      globalSkills,
      workspaceSkills,
      selectedWorkspace,
    };
  }

  linkSkill(params: {
    skillName: string;
    scope: 'global' | 'workspace';
    workspacePath?: string;
  }): InstalledSkillEntry {
    const config = this.state.getConfig();
    const dirs = this.getVaultSubdirs(config.vaultRoot);
    this.ensureVaultDirs(config.vaultRoot);

    const safeName = path.basename(params.skillName.trim());
    if (!safeName || safeName === '.' || safeName === '..') {
      throw new Error('Invalid skill name.');
    }

    const vaultSkillPath = path.join(dirs.skills, safeName);
    if (!fs.existsSync(vaultSkillPath) || !fs.statSync(vaultSkillPath).isDirectory()) {
      throw new Error(`Skill "${safeName}" does not exist in Vault (${dirs.skills}).`);
    }

    const skillMd = path.join(vaultSkillPath, 'SKILL.md');
    if (!fs.existsSync(skillMd) || fs.statSync(skillMd).size === 0) {
      throw new Error(
        `Skill "${safeName}" is missing a non-empty SKILL.md. Refusing to link so Antigravity's skill loader stays clean.`,
      );
    }

    let targetSkillsDir: string;
    if (params.scope === 'global') {
      targetSkillsDir = this.paths.globalSkillsDir;
    } else {
      const ws = params.workspacePath?.trim();
      if (!ws) {
        throw new Error('workspacePath is required for workspace-scoped skill linking.');
      }
      if (!fs.existsSync(ws)) {
        throw new Error(`Workspace directory does not exist: ${ws}`);
      }
      targetSkillsDir = path.join(ws, '.agents', 'skills');
    }

    fs.mkdirSync(targetSkillsDir, { recursive: true });
    const linkPath = path.join(targetSkillsDir, safeName);

    const skillshareSet = this.readSkillshareManaged(targetSkillsDir);
    if (skillshareSet.has(safeName)) {
      throw new Error(
        `Refusing to link "${safeName}": it is managed by skillshare in ${targetSkillsDir}.`,
      );
    }

    if (fs.existsSync(linkPath)) {
      const lstat = fs.lstatSync(linkPath);
      if (lstat.isSymbolicLink()) {
        const currentTarget = path.resolve(path.dirname(linkPath), fs.readlinkSync(linkPath));
        if (currentTarget.toLowerCase() === path.resolve(vaultSkillPath).toLowerCase()) {
          // Already linked to this exact vault skill
          this.state.upsertLinkRecord({
            name: safeName,
            scope: params.scope,
            scopePath: targetSkillsDir,
            linkPath,
            vaultSkillPath,
            createdAt: new Date().toISOString(),
          });
          return this.scanSkillsDir(targetSkillsDir, params.scope, dirs.skills).find(
            (e) => e.name === safeName,
          )!;
        }
        throw new Error(
          `Refusing to overwrite existing external symlink/junction at ${linkPath} -> ${currentTarget}.`,
        );
      }
      throw new Error(
        `Refusing to overwrite existing local directory at ${linkPath}. Use "Adopt to Vault" first.`,
      );
    }

    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(vaultSkillPath, linkPath, linkType);

    if (!fs.existsSync(path.join(linkPath, 'SKILL.md'))) {
      removeJunctionSafe(linkPath);
      throw new Error(`Junction verification failed for ${linkPath}.`);
    }

    this.state.upsertLinkRecord({
      name: safeName,
      scope: params.scope,
      scopePath: targetSkillsDir,
      linkPath,
      vaultSkillPath,
      createdAt: new Date().toISOString(),
    });

    if (params.scope === 'workspace' && params.workspacePath) {
      const bookmarks = new Set(config.workspaceBookmarks);
      bookmarks.add(path.resolve(params.workspacePath));
      this.state.saveConfig({ workspaceBookmarks: Array.from(bookmarks) });
    }

    return this.scanSkillsDir(targetSkillsDir, params.scope, dirs.skills).find(
      (e) => e.name === safeName,
    )!;
  }

  unlinkSkill(params: {
    skillName: string;
    scope: 'global' | 'workspace';
    workspacePath?: string;
  }): { unlinked: string } {
    const config = this.state.getConfig();
    const dirs = this.getVaultSubdirs(config.vaultRoot);
    const safeName = path.basename(params.skillName.trim());
    const targetSkillsDir =
      params.scope === 'global'
        ? this.paths.globalSkillsDir
        : path.join(params.workspacePath?.trim() || '', '.agents', 'skills');
    const linkPath = path.join(targetSkillsDir, safeName);

    if (!fs.existsSync(linkPath)) {
      throw new Error(`Skill link not found: ${linkPath}`);
    }

    const lstat = fs.lstatSync(linkPath);
    if (!lstat.isSymbolicLink()) {
      throw new Error(`Refusing to unlink "${safeName}": ${linkPath} is a real directory, not a junction.`);
    }

    const skillshareSet = this.readSkillshareManaged(targetSkillsDir);
    if (skillshareSet.has(safeName)) {
      throw new Error(`Refusing to unlink "${safeName}": managed by skillshare.`);
    }

    const targetResolved = path.resolve(path.dirname(linkPath), fs.readlinkSync(linkPath));
    if (!isPathInside(dirs.skills, targetResolved)) {
      throw new Error(
        `Refusing to unlink "${safeName}": target ${targetResolved} is outside HDD Vault (${dirs.skills}).`,
      );
    }

    removeJunctionSafe(linkPath);
    this.state.removeLinkRecord(linkPath);
    return { unlinked: linkPath };
  }

  adoptLocalSkillToVault(skillName: string): InstalledSkillEntry {
    const config = this.state.getConfig();
    const dirs = this.getVaultSubdirs(config.vaultRoot);
    this.ensureVaultDirs(config.vaultRoot);

    const safeName = path.basename(skillName.trim());
    const localPath = path.join(this.paths.globalSkillsDir, safeName);
    if (!fs.existsSync(localPath)) {
      throw new Error(`Local skill not found: ${localPath}`);
    }
    const lstat = fs.lstatSync(localPath);
    if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
      throw new Error(`"${safeName}" is already a symlink/junction or not a directory.`);
    }
    if (!fs.existsSync(path.join(localPath, 'SKILL.md'))) {
      throw new Error(`"${safeName}" has no SKILL.md; refusing to adopt.`);
    }

    const vaultDest = path.join(dirs.skills, safeName);
    if (fs.existsSync(vaultDest)) {
      throw new Error(`A skill named "${safeName}" already exists in Vault (${vaultDest}).`);
    }

    copyDirRecursive(localPath, vaultDest);
    if (!fs.existsSync(path.join(vaultDest, 'SKILL.md'))) {
      throw new Error(`Copy verification failed for ${vaultDest}; local skill untouched.`);
    }

    fs.rmSync(localPath, { recursive: true, force: true });
    return this.linkSkill({ skillName: safeName, scope: 'global' });
  }

  createVaultSkillScaffold(skillName: string, description: string): VaultSkillItem {
    const config = this.state.getConfig();
    const dirs = this.getVaultSubdirs(config.vaultRoot);
    this.ensureVaultDirs(config.vaultRoot);

    const safeName = path
      .basename(skillName.trim().toLowerCase())
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-|-$/g, '');
    if (!safeName) {
      throw new Error('Invalid skill name. Use lowercase letters, numbers, and hyphens.');
    }

    const skillDir = path.join(dirs.skills, safeName);
    if (fs.existsSync(skillDir)) {
      throw new Error(`Vault skill "${safeName}" already exists.`);
    }
    fs.mkdirSync(skillDir, { recursive: true });
    const skillMd = path.join(skillDir, 'SKILL.md');
    const cleanDesc = description.trim() || `Custom skill ${safeName} stored in Antigravity HDD Vault.`;
    fs.writeFileSync(
      skillMd,
      `---\nname: ${safeName}\ndescription: ${cleanDesc}\n---\n\n# ${safeName}\n\nDescribe workflow instructions here.\n`,
      'utf8',
    );

    return {
      name: safeName,
      vaultPath: skillDir,
      hasSkillMd: true,
      description: cleanDesc,
      bytes: fs.statSync(skillMd).size,
      linkedGlobal: false,
      linkedWorkspaces: [],
    };
  }
}
