import { Request } from '@enonic-types/core';
import { userIsAdmin } from '../../utils/auth-utils';
import * as appLib from '/lib/xp/app';
import * as nodeLib from '/lib/xp/node';
import * as projectLib from '/lib/xp/project';
import { Project } from '/lib/xp/project';
import { Content } from '/lib/xp/content';
import { RepoNode } from '/lib/xp/node';
import { runInContext } from '../../context/run-in-context';
import { logger } from '../../utils/logging';
import { getRepoConnection } from '../../repos/repo-utils';
import { CuratedTargetExpectation, restoreCuratedTargetMetadata } from './metadata';
import { LAYERS_ANON_USER, LAYERS_ID_PROVIDER, CONTENT_ROOT_REPO_ID } from '../../constants';
import { forceArray } from '../../utils/array-utils';
import { NON_LOCALIZED_QUERY_FILTER } from '../../localization/layers-repo-utils/localization-state-filters';
import {
    CuratedBranch,
    CURATED_CONTENT_ROOT_PATH,
    curatedJsonResponse as jsonResponse,
    getProjectParents as getParents,
    hasRequiredProjectTopology,
    isCuratedBranch,
    isCuratedContentId,
    isCuratedContentPath,
    isCuratedImportEnabled,
    isCuratedRepository,
    isJsonRequest,
    isRecord,
    REQUIRED_PROJECTS,
} from '../safety';

const MAX_RELOCATION_ENTRIES = 20000;
const MAX_RELOCATION_DESCENDANTS = 1000;

type ImportEntry = {
    contentId: string;
    paths: Partial<Record<CuratedBranch, string>>;
    repoId: string;
    branches: Array<CuratedBranch>;
};

type RequestBody = {
    action?:
        | 'configure-login'
        | 'configure-projects'
        | 'prepare-project-import'
        | 'normalize-import-paths'
        | 'restore-metadata'
        | 'synchronize-published'
        | 'publish-inherited-layer-content';
    applications?: RequiredApplication[];
    projects?: Project[];
    repository?: string;
    branch?: CuratedBranch;
    entries?: ImportEntry[];
    expectations?: CuratedTargetExpectation[];
    allowLocalRestructure?: boolean;
};

type LayersLoginBean = {
    ensure: (idProviderName: string, userLogin: string) => unknown;
};

// The id provider in the vhost mappings for layer requests is not part of the curated export.
const ensureLayersLogin = () =>
    runInContext({ asAdmin: true }, () => {
        const bean = __.newBean(
            'no.nav.navno.curatedexport.target.CuratedLayersLogin'
        ) as LayersLoginBean;
        return __.toNativeObject(bean.ensure(LAYERS_ID_PROVIDER, LAYERS_ANON_USER)) as {
            createdIdProvider: boolean;
            createdUser: boolean;
        };
    });

// Turns off the system id provider's first-run admin creation wizard so the regular su login form is shown.
const disableAdminUserCreation = () => {
    const connection = nodeLib.connect({
        repoId: 'system-repo',
        branch: 'master',
        principals: ['role:system.admin'],
    });
    const idProvider = connection.get<Record<string, unknown>>('/identity/system') as {
        idProvider?: { config?: { adminUserCreationEnabled?: boolean } };
    } | null;
    if (!idProvider?.idProvider?.config?.adminUserCreationEnabled) {
        return { disabledAdminUserCreation: false };
    }
    connection.modify({
        key: '/identity/system',
        editor: (systemIdProvider) => {
            const configuredIdProvider = systemIdProvider as typeof idProvider;
            delete configuredIdProvider!.idProvider!.config!.adminUserCreationEnabled;
            return systemIdProvider;
        },
    });
    return { disabledAdminUserCreation: true };
};

const configureLogin = () => ({
    ...disableAdminUserCreation(),
    layersLogin: ensureLayersLogin(),
});

type RequiredApplication = {
    key: string;
    version: string | null;
    installed: boolean;
    started: boolean;
    required?: boolean;
};

const isPrincipalKey = (value: unknown) =>
    typeof value === 'string' &&
    /^(role:[a-zA-Z0-9._-]+|(user|group):[a-zA-Z0-9._-]+:[^:\s/\\]+)$/.test(value);

const isProjectPermissions = (value: unknown) =>
    isRecord(value) &&
    Object.keys(value).every(
        (role) =>
            ['owner', 'editor', 'author', 'contributor', 'viewer'].includes(role) &&
            Array.isArray(value[role]) &&
            value[role].every(isPrincipalKey)
    );

const isProjectReadAccess = (value: unknown) =>
    isRecord(value) &&
    Object.keys(value).every((key) => key === 'public' && typeof value[key] === 'boolean');

const hasUnsafeProperty = (value: unknown): boolean => {
    if (Array.isArray(value)) {
        return value.some(hasUnsafeProperty);
    }
    return (
        isRecord(value) &&
        Object.keys(value).some(
            (key) =>
                ['__proto__', 'prototype', 'constructor'].includes(key) ||
                hasUnsafeProperty(value[key])
        )
    );
};

const isImportEntry = (value: unknown): value is ImportEntry => {
    if (
        !isRecord(value) ||
        !isCuratedRepository(value.repoId) ||
        !isCuratedContentId(value.contentId) ||
        !isRecord(value.paths) ||
        !Array.isArray(value.branches) ||
        value.branches.length === 0 ||
        value.branches.length > 2 ||
        value.branches.some((branch) => !isCuratedBranch(branch))
    ) {
        return false;
    }
    const paths = value.paths;
    const branches = value.branches;
    return (
        Object.keys(paths).every(
            (branch) =>
                isCuratedBranch(branch) &&
                branches.includes(branch) &&
                isCuratedContentPath(paths[branch])
        ) && branches.every((branch) => isCuratedContentPath(paths[branch]))
    );
};

const hasDuplicateTargets = (entries: ImportEntry[]) => {
    const ids = new Set<string>();
    const paths = new Set<string>();
    return entries.some((entry) => {
        return entry.branches.some((branch) => {
            const id = `${entry.repoId}:${branch}:${entry.contentId}`;
            const path = `${entry.repoId}:${branch}:${entry.paths[branch]}`;
            if (ids.has(id) || paths.has(path)) {
                return true;
            }
            ids.add(id);
            paths.add(path);
            return false;
        });
    });
};

const validateRequest = (body: RequestBody) => {
    if (!isRecord(body) || hasUnsafeProperty(body)) {
        throw new Error('Invalid request object');
    }
    if (
        (body.allowLocalRestructure !== undefined &&
            typeof body.allowLocalRestructure !== 'boolean') ||
        (body.allowLocalRestructure === true && body.action !== 'prepare-project-import')
    ) {
        throw new Error('Invalid allowLocalRestructure option');
    }
    if (
        (body.repository !== undefined && !isCuratedRepository(body.repository)) ||
        (body.branch !== undefined && !isCuratedBranch(body.branch))
    ) {
        throw new Error('Invalid import repository or branch');
    }
    if (
        body.entries !== undefined &&
        (!Array.isArray(body.entries) ||
            !body.entries.every(isImportEntry) ||
            hasDuplicateTargets(body.entries))
    ) {
        throw new Error('Invalid import entries');
    }
    if (
        body.repository &&
        body.branch &&
        body.entries?.some(
            (entry) => entry.repoId !== body.repository || !entry.branches.includes(body.branch!)
        )
    ) {
        throw new Error('Import items do not match the requested repository and branch');
    }
};

const assertContentOwnership = (
    node: RepoNode<Content> | null,
    contentId?: string,
    contentPath?: string
) => {
    if (
        node &&
        (!isCuratedContentPath(node._path) ||
            (node._nodeType !== undefined && node._nodeType !== 'content') ||
            (contentId !== undefined && node._id !== contentId) ||
            (contentPath !== undefined && node._path !== contentPath))
    ) {
        throw new Error('The target node does not belong to the selected content');
    }
};

const getSelectedDescendantIds = (
    connection: ReturnType<typeof getRepoConnection>,
    content: RepoNode<Content>,
    selectedIds: Set<string>,
    allowUnselected: boolean
) => {
    const result = connection.findChildren({
        parentKey: content._id,
        recursive: true,
        start: 0,
        count: MAX_RELOCATION_DESCENDANTS + 1,
    });
    if (
        !result ||
        typeof result.total !== 'number' ||
        !isFinite(result.total) ||
        result.total % 1 !== 0 ||
        result.total < 0 ||
        result.total > MAX_RELOCATION_DESCENDANTS ||
        result.hits.length !== result.total
    ) {
        throw new Error(
            `Cannot completely inspect descendants of ${content._id}; limit is ${MAX_RELOCATION_DESCENDANTS}`
        );
    }
    const ids = new Set<string>();
    result.hits.forEach(({ id }) => {
        // Local content outside the selection moves along with its parent, as in a normal XP move
        if (allowUnselected && !selectedIds.has(id)) {
            return;
        }
        if (!selectedIds.has(id) || ids.has(id) || id === content._id) {
            throw new Error(
                `Cannot relocate ${content._id}: unselected or inconsistent descendant ${id}`
            );
        }
        const descendant = connection.get<Content>(id);
        assertContentOwnership(descendant, id);
        if (!descendant?._path.startsWith(`${content._path}/`)) {
            throw new Error(`Cannot verify descendant ${id} of ${content._id}`);
        }
        ids.add(id);
    });
    return ids;
};

const validateProjects = (projects: Project[]) => {
    if (projects.length !== REQUIRED_PROJECTS.length) {
        throw new Error(`Expected ${REQUIRED_PROJECTS.length} projects, got ${projects.length}`);
    }

    REQUIRED_PROJECTS.forEach((expectedProject, index) => {
        const project = projects[index];
        if (
            !isRecord(project) ||
            !Array.isArray(project.parents) ||
            project.parents.some((parent) => typeof parent !== 'string') ||
            typeof project.displayName !== 'string' ||
            (project.description !== undefined && typeof project.description !== 'string') ||
            (project.siteConfig !== undefined &&
                (!Array.isArray(project.siteConfig) ||
                    project.siteConfig.some(
                        (config) =>
                            !isRecord(config) ||
                            typeof config.applicationKey !== 'string' ||
                            (config.config !== undefined && !isRecord(config.config))
                    ))) ||
            (project.permissions !== undefined && !isProjectPermissions(project.permissions)) ||
            (project.readAccess !== undefined && !isProjectReadAccess(project.readAccess))
        ) {
            throw new Error(`Invalid project configuration for "${expectedProject.id}"`);
        }
        if (!hasRequiredProjectTopology(project, expectedProject)) {
            throw new Error(
                `Project topology mismatch for expected project "${expectedProject.id}"`
            );
        }
    });
};

const comparableProject = (project: Project) => ({
    id: project.id,
    displayName: project.displayName,
    description: project.description || '',
    language: project.language,
    parents: getParents(project),
    siteConfig: project.siteConfig || [],
    permissions: project.permissions || {},
    readAccess: project.readAccess || {},
});

const matchesProject = (actual: Project | null, expected: Project) =>
    !!actual &&
    JSON.stringify(comparableProject(actual)) === JSON.stringify(comparableProject(expected));

// Parents, permissions and read access are verified separately and never modified here.
const modifyProjectMetadata = (project: Project) =>
    projectLib.modify({
        id: project.id,
        displayName: project.displayName,
        description: project.description,
        language: project.language,
        siteConfig: project.siteConfig || [],
    });

const configureDefaultProject = (project: Project) => {
    try {
        modifyProjectMetadata(project);
    } catch (error) {
        if (!String(error).includes('Default project has no roles')) {
            throw error;
        }
    }

    const configuredProject = projectLib.get({ id: project.id });
    if (!configuredProject) {
        throw new Error('Default project was not found after configuration');
    }

    const expected = comparableProject({
        ...project,
        permissions: undefined,
        readAccess: undefined,
    });
    const actual = comparableProject({
        ...configuredProject,
        permissions: undefined,
        readAccess: undefined,
    });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error(`Default project verification failed: ${JSON.stringify(actual)}`);
    }
};

const configureChildProject = (project: Project) => {
    const existingProject = projectLib.get({ id: project.id });
    if (existingProject) {
        modifyProjectMetadata(project);
        if (!matchesProject(projectLib.get({ id: project.id }), project)) {
            throw new Error(`Existing project "${project.id}" does not match the manifest`);
        }
        return;
    }

    projectLib.create({
        id: project.id,
        displayName: project.displayName,
        description: project.description,
        language: project.language,
        parents: getParents(project),
        siteConfig: project.siteConfig || [],
        permissions: project.permissions,
        readAccess: { public: Boolean((project.readAccess as { public?: boolean })?.public) },
    });

    if (!matchesProject(projectLib.get({ id: project.id }), project)) {
        throw new Error(`Created project "${project.id}" does not match the manifest`);
    }
};

const configureProjects = (projects: Project[]) => {
    validateProjects(projects);
    projects.slice(1).forEach((project) => {
        const existingProject = projectLib.get({ id: project.id });
        if (
            existingProject &&
            (JSON.stringify(getParents(existingProject)) !== JSON.stringify(getParents(project)) ||
                JSON.stringify(existingProject.permissions || {}) !==
                    JSON.stringify(project.permissions || {}) ||
                JSON.stringify(existingProject.readAccess || {}) !==
                    JSON.stringify(project.readAccess || {}))
        ) {
            throw new Error(`Existing project "${project.id}" has incompatible topology or access`);
        }
    });
    configureDefaultProject(projects[0]);
    projects.slice(1).forEach(configureChildProject);
    return projects.map(({ id }) => projectLib.get({ id }));
};

const getMinorVersion = (version: string | null) => version?.split('.').slice(0, 2).join('.');

const validateApplications = (applications: RequiredApplication[]) => {
    applications
        .filter(({ required }) => required !== false)
        .forEach((expectedApplication) => {
            if (
                !expectedApplication.installed ||
                !expectedApplication.started ||
                !expectedApplication.version
            ) {
                throw new Error(
                    `Source application "${expectedApplication.key}" was not installed, started, and versioned`
                );
            }
            const application = appLib.get({ key: expectedApplication.key });
            if (!application) {
                throw new Error(
                    `Required application "${expectedApplication.key}" is not installed`
                );
            }
            if (!application.started) {
                throw new Error(`Required application "${expectedApplication.key}" is not started`);
            }
            if (application.version !== expectedApplication.version) {
                // The sandbox scripts may install another patch of the same minor version.
                if (
                    getMinorVersion(application.version) !==
                    getMinorVersion(expectedApplication.version)
                ) {
                    throw new Error(
                        `Required application "${expectedApplication.key}" has version "${application.version}", expected "${expectedApplication.version}"`
                    );
                }
                logger.warning(
                    `Required application "${expectedApplication.key}" has version "${application.version}", source has "${expectedApplication.version}"`
                );
            }
        });
};

const getParentPath = (path: string) => path.slice(0, path.lastIndexOf('/'));

type RelocationEntry = {
    contentId: string;
    targetPath: string;
    content: RepoNode<Content> | null;
};

type Relocation = {
    contentId: string;
    sourcePath: string;
    targetPath: string;
    affected: Array<{ contentId: string; targetPath: string }>;
};

type OccupantRename = {
    contentId: string;
    oldPath: string;
    newPath: string;
    newName: string;
    affected: Array<{ contentId: string; targetPath: string }>;
};

const orderRelocationEntries = (entries: RelocationEntry[]) => {
    const entriesById = new Map(entries.map((entry) => [entry.contentId, entry]));
    const sourceIds = new Map<string, string>();
    const targetIds = new Map<string, string>();
    entries.forEach((entry) => {
        if (entry.content) {
            sourceIds.set(entry.content._path, entry.contentId);
        }
        targetIds.set(entry.targetPath, entry.contentId);
    });
    const nearestAncestor = (path: string, ids: Map<string, string>) => {
        let parentPath = getParentPath(path);
        while (parentPath) {
            const id = ids.get(parentPath);
            if (id) {
                return id;
            }
            parentPath = getParentPath(parentPath);
        }
        return null;
    };
    const ordered: RelocationEntry[] = [];
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (entry: RelocationEntry) => {
        if (visited.has(entry.contentId)) {
            return;
        }
        if (visiting.has(entry.contentId)) {
            throw new Error('Cannot safely order conflicting source and destination subtrees');
        }
        visiting.add(entry.contentId);
        const ancestors = [
            entry.content ? nearestAncestor(entry.content._path, sourceIds) : null,
            nearestAncestor(entry.targetPath, targetIds),
        ];
        ancestors.forEach((id) => {
            if (id) {
                visit(entriesById.get(id)!);
            }
        });
        visiting.delete(entry.contentId);
        visited.add(entry.contentId);
        ordered.push(entry);
    };
    entries
        .slice()
        .sort((left, right) => left.targetPath.length - right.targetPath.length)
        .forEach(visit);
    return ordered;
};

const planImportRelocations = (
    connection: ReturnType<typeof getRepoConnection>,
    branch: CuratedBranch,
    entries: ImportEntry[],
    allowMissing: boolean,
    allowLocalRestructure: boolean
) => {
    connection.refresh('SEARCH');
    const selectedIds = new Set(entries.map(({ contentId }) => contentId));
    const positions = new Map<string, string>();
    const idsAtPaths = new Map<string, string>();
    const targetPaths = new Set<string>();
    const selected = entries.map((entry) => {
        const content = connection.get<Content>(entry.contentId);
        assertContentOwnership(content, entry.contentId);
        if (!content && !allowMissing) {
            throw new Error(`Native-imported selected content is missing: ${entry.contentId}`);
        }
        if (content) {
            if (idsAtPaths.has(content._path)) {
                throw new Error(`Selected IDs have conflicting current paths: ${content._path}`);
            }
            positions.set(entry.contentId, content._path);
            idsAtPaths.set(content._path, entry.contentId);
        }
        targetPaths.add(entry.paths[branch]!);
        return { contentId: entry.contentId, targetPath: entry.paths[branch]!, content };
    });
    const vacatedPaths = new Set<string>();
    const renamedOccupantsAtPaths = new Map<string, string>();
    const occupantAt = (path: string) => {
        const selectedId = idsAtPaths.get(path);
        if (selectedId) {
            return selectedId;
        }
        const renamedOccupantId = renamedOccupantsAtPaths.get(path);
        if (renamedOccupantId) {
            return renamedOccupantId;
        }
        if (vacatedPaths.has(path)) {
            return null;
        }
        const node = connection.get<Content>(path);
        if (path !== '/content') {
            assertContentOwnership(node, undefined, path);
        }
        // A selected node may already have vacated this stored path in the simulated plan.
        return node && !selectedIds.has(node._id) ? node._id : null;
    };
    const relocations: Relocation[] = [];
    const occupantRenames: OccupantRename[] = [];
    const deferredRelocations: string[] = [];
    orderRelocationEntries(selected).forEach((entry) => {
        const occupant = occupantAt(entry.targetPath);
        if (occupant && occupant !== entry.contentId) {
            if (!allowLocalRestructure || selectedIds.has(occupant)) {
                throw new Error(
                    `Cannot relocate ${entry.contentId}: target ${entry.targetPath} is occupied by ${occupant}; no content will be deleted`
                );
            }
            const node = connection.get<Content>(occupant);
            assertContentOwnership(node, occupant, entry.targetPath);
            if (!node) {
                throw new Error(`Could not find local occupant ${occupant} at ${entry.targetPath}`);
            }
            const parentPath = getParentPath(entry.targetPath);
            const baseName = `${node._name}-lokal-${node._id.slice(0, 8)}`;
            let newName = baseName;
            let suffix = 2;
            let newPath = `${parentPath}/${newName}`;
            while (
                targetPaths.has(newPath) ||
                renamedOccupantsAtPaths.has(newPath) ||
                connection.get<Content>(newPath)
            ) {
                newName = `${baseName}-${suffix}`;
                suffix += 1;
                newPath = `${parentPath}/${newName}`;
            }
            const affected: OccupantRename['affected'] = [];
            positions.forEach((path, contentId) => {
                if (path === entry.targetPath || path.startsWith(`${entry.targetPath}/`)) {
                    affected.push({
                        contentId,
                        targetPath: `${newPath}${path.slice(entry.targetPath.length)}`,
                    });
                }
            });
            vacatedPaths.add(entry.targetPath);
            renamedOccupantsAtPaths.set(newPath, occupant);
            affected.forEach(({ contentId, targetPath }) => {
                idsAtPaths.delete(positions.get(contentId)!);
                positions.set(contentId, targetPath);
                idsAtPaths.set(targetPath, contentId);
            });
            occupantRenames.push({
                contentId: occupant,
                oldPath: entry.targetPath,
                newPath,
                newName,
                affected,
            });
        }
        const sourcePath = positions.get(entry.contentId);
        if (!entry.content || !sourcePath || sourcePath === entry.targetPath) {
            return;
        }
        if (entry.targetPath.startsWith(`${sourcePath}/`)) {
            throw new Error(`Cannot move ${entry.contentId} into its own subtree`);
        }
        getSelectedDescendantIds(connection, entry.content, selectedIds, allowLocalRestructure);
        if (!occupantAt(getParentPath(entry.targetPath))) {
            if (!allowMissing) {
                throw new Error(
                    `Destination parent is missing for selected content ${entry.contentId}`
                );
            }
            deferredRelocations.push(entry.contentId);
            return;
        }
        const affected: Relocation['affected'] = [];
        positions.forEach((path, contentId) => {
            if (path === sourcePath || path.startsWith(`${sourcePath}/`)) {
                affected.push({
                    contentId,
                    targetPath: `${entry.targetPath}${path.slice(sourcePath.length)}`,
                });
            }
        });
        affected.forEach(({ contentId }) => idsAtPaths.delete(positions.get(contentId)!));
        affected.forEach(({ contentId, targetPath }) => {
            positions.set(contentId, targetPath);
            idsAtPaths.set(targetPath, contentId);
        });
        relocations.push({
            contentId: entry.contentId,
            sourcePath,
            targetPath: entry.targetPath,
            affected,
        });
    });
    selected.forEach((entry) => {
        if (
            entry.content &&
            positions.get(entry.contentId) !== entry.targetPath &&
            !deferredRelocations.includes(entry.contentId)
        ) {
            throw new Error(
                `Relocation would displace selected content ${entry.contentId} from its required path`
            );
        }
    });
    return { relocations, deferredRelocations, selectedIds, occupantRenames };
};

const relocateImportPaths = (
    repository: string,
    branch: CuratedBranch,
    entries: ImportEntry[],
    allowMissing: boolean,
    allowLocalRestructure = false
) => {
    if (
        !isCuratedRepository(repository) ||
        !isCuratedBranch(branch) ||
        entries.length > MAX_RELOCATION_ENTRIES ||
        entries.some((entry) => entry.repoId !== repository || !entry.branches.includes(branch))
    ) {
        throw new Error(`Invalid relocation batch for ${repository}:${branch}`);
    }

    return runInContext({ repository, branch, asAdmin: true }, () => {
        const connection = getRepoConnection({ repoId: repository, branch, asAdmin: true });
        // Validate every planned subtree effect before starting XP's non-transactional moves.
        const plan = planImportRelocations(
            connection,
            branch,
            entries,
            allowMissing,
            allowLocalRestructure
        );
        plan.occupantRenames
            .slice()
            .sort((left, right) => right.oldPath.length - left.oldPath.length)
            .forEach((rename) => {
                connection.refresh('SEARCH');
                const occupant = connection.get<Content>(rename.contentId);
                assertContentOwnership(occupant, rename.contentId, rename.oldPath);
                if (!occupant || connection.get<Content>(rename.newPath)) {
                    throw new Error(
                        `Local occupant changed before rename: ${rename.contentId} at ${rename.oldPath}`
                    );
                }
                if (
                    !connection.move({
                        source: rename.contentId,
                        target: rename.newPath,
                    })
                ) {
                    throw new Error(`Could not rename local occupant ${rename.contentId}`);
                }
                rename.affected.forEach(({ contentId, targetPath }) => {
                    const moved = connection.get<Content>(contentId);
                    assertContentOwnership(moved, contentId, targetPath);
                    if (!moved) {
                        throw new Error(
                            `Selected content disappeared while renaming local occupant ${rename.contentId}`
                        );
                    }
                });
                logger.info(
                    `Renamed local occupant in ${repository}:${branch}: ${rename.contentId} ${rename.oldPath} -> ${rename.newName}`
                );
            });
        plan.relocations.forEach((relocation) => {
            connection.refresh('SEARCH');
            const content = connection.get<Content>(relocation.contentId);
            assertContentOwnership(content, relocation.contentId, relocation.sourcePath);
            if (!content) {
                throw new Error(
                    `Selected content disappeared before relocation: ${relocation.contentId}`
                );
            }
            const target = connection.get<Content>(relocation.targetPath);
            const parentPath = getParentPath(relocation.targetPath);
            const parent = connection.get<Content>(parentPath);
            if (parentPath !== '/content') {
                assertContentOwnership(parent, undefined, parentPath);
            }
            if (target || !parent) {
                throw new Error(`Destination changed before relocation of ${relocation.contentId}`);
            }
            const descendants = getSelectedDescendantIds(
                connection,
                content,
                plan.selectedIds,
                allowLocalRestructure
            );
            if (
                descendants.size !== relocation.affected.length - 1 ||
                relocation.affected.some(
                    ({ contentId }) =>
                        contentId !== relocation.contentId && !descendants.has(contentId)
                )
            ) {
                throw new Error(`Subtree changed before relocation of ${relocation.contentId}`);
            }
            if (!connection.move({ source: relocation.contentId, target: relocation.targetPath })) {
                throw new Error(`Could not relocate selected content ${relocation.contentId}`);
            }
            relocation.affected.forEach(({ contentId, targetPath }) => {
                const moved = connection.get<Content>(contentId);
                assertContentOwnership(moved, contentId, targetPath);
                if (!moved) {
                    throw new Error(`Selected content disappeared during relocation: ${contentId}`);
                }
            });
        });
        return {
            relocatedPaths: plan.relocations.length,
            deferredRelocations: plan.deferredRelocations,
            renamedOccupants: plan.occupantRenames.map(({ contentId, oldPath, newName }) => ({
                contentId,
                oldPath,
                newName,
            })),
        };
    });
};

const prepareProjectImport = (
    repository: string,
    branch: CuratedBranch,
    entries: ImportEntry[],
    allowLocalRestructure: boolean
) => {
    const result = relocateImportPaths(repository, branch, entries, true, allowLocalRestructure);
    return {
        relocatedInheritedCollisions: result.relocatedPaths,
        deferredRelocations: result.deferredRelocations,
        renamedOccupants: result.renamedOccupants,
    };
};

const normalizeImportPaths = (repository: string, branch: CuratedBranch, entries: ImportEntry[]) =>
    relocateImportPaths(repository, branch, entries, false).relocatedPaths;

const synchronizePublished = (repository: string, entries: ImportEntry[]) => {
    if (
        !isCuratedRepository(repository) ||
        entries.length > MAX_RELOCATION_ENTRIES ||
        entries.some(
            (entry) =>
                entry.repoId !== repository ||
                !entry.branches.includes('draft') ||
                !entry.branches.includes('master')
        )
    ) {
        throw new Error(`Invalid published synchronization batch for ${repository}`);
    }

    return runInContext({ repository, branch: 'draft', asAdmin: true }, () => {
        const connection = getRepoConnection({
            repoId: repository,
            branch: 'draft',
            asAdmin: true,
        });
        let synchronizedEntries = 0;
        for (let start = 0; start < entries.length; start += 100) {
            const batch = entries.slice(start, start + 100);
            batch.forEach((entry) => {
                const content = connection.get<Content>(entry.contentId);
                assertContentOwnership(content, entry.contentId, entry.paths.draft);
                if (!content) {
                    throw new Error(`Selected draft content is missing: ${entry.contentId}`);
                }
            });
            const result = connection.push({
                keys: batch.map(({ contentId }) => contentId),
                target: 'master',
                resolve: false,
            });
            if (result.failed.length > 0 || result.success.length !== batch.length) {
                throw new Error(
                    `Could not synchronize published content: ${JSON.stringify(result.failed)}`
                );
            }
            synchronizedEntries += batch.length;
        }
        return synchronizedEntries;
    });
};

const LAYER_BATCH_SIZE = 100;

const getNodesById = (connection: ReturnType<typeof getRepoConnection>, ids: string[]) =>
    forceArray(connection.get<Content>(ids)).reduce<Record<string, RepoNode<Content>>>(
        (nodesById, node) => {
            nodesById[node._id] = node;
            return nodesById;
        },
        {}
    );

const getInheritedContentIds = (connection: ReturnType<typeof getRepoConnection>) => {
    const ids: string[] = [];
    let total = 0;
    do {
        const result = connection.query({
            start: ids.length,
            count: 1000,
            query: `_path = "${CURATED_CONTENT_ROOT_PATH}" OR _path LIKE "${CURATED_CONTENT_ROOT_PATH}/*"`,
            filters: { boolean: { must: NON_LOCALIZED_QUERY_FILTER } },
        });
        total = result.total;
        if (result.hits.length === 0) {
            break;
        }
        result.hits.forEach(({ id }) => ids.push(id));
    } while (ids.length < total);
    return ids;
};

// Import mode disables the listeners that publish inherited layer content (see publish-events.ts),
// so inherited copies of content published in the root project are pushed to the layer master here.
const publishInheritedLayerContent = (repository: string) => {
    if (!isCuratedRepository(repository) || repository === CONTENT_ROOT_REPO_ID) {
        throw new Error(`Invalid layer repository ${repository}`);
    }

    return runInContext({ repository, branch: 'draft', asAdmin: true }, () => {
        const layerDraft = getRepoConnection({
            repoId: repository,
            branch: 'draft',
            asAdmin: true,
        });
        const layerMaster = getRepoConnection({
            repoId: repository,
            branch: 'master',
            asAdmin: true,
        });
        const rootDraft = getRepoConnection({
            repoId: CONTENT_ROOT_REPO_ID,
            branch: 'draft',
            asAdmin: true,
        });
        const rootMaster = getRepoConnection({
            repoId: CONTENT_ROOT_REPO_ID,
            branch: 'master',
            asAdmin: true,
        });

        const pending: Array<{ id: string; depth: number }> = [];
        const pendingMoves: Array<{ id: string; targetPath: string; depth: number }> = [];
        const inheritedIds = getInheritedContentIds(layerDraft);
        for (let start = 0; start < inheritedIds.length; start += LAYER_BATCH_SIZE) {
            const ids = inheritedIds.slice(start, start + LAYER_BATCH_SIZE);
            const layerDraftNodes = getNodesById(layerDraft, ids);
            const layerMasterNodes = getNodesById(layerMaster, ids);
            const rootDraftNodes = getNodesById(rootDraft, ids);
            const rootMasterNodes = getNodesById(rootMaster, ids);
            ids.forEach((id) => {
                const layerNode = layerDraftNodes[id];
                const rootDraftNode = rootDraftNodes[id];
                const rootMasterNode = rootMasterNodes[id];
                const layerMasterNode = layerMasterNodes[id];
                if (!layerNode || !isCuratedContentPath(layerNode._path) || !rootDraftNode) {
                    return;
                }
                const depth = layerNode._path.split('/').length;
                if (
                    layerMasterNode &&
                    layerMasterNode._path !== layerNode._path &&
                    rootDraftNode._path === layerNode._path &&
                    rootMasterNode?._path === layerNode._path
                ) {
                    pendingMoves.push({ id, targetPath: layerNode._path, depth });
                }
                if (
                    rootDraftNode._versionKey !== rootMasterNode?._versionKey ||
                    layerMasterNode?._versionKey === layerNode._versionKey
                ) {
                    return;
                }
                pending.push({ id, depth });
            });
        }

        // XP only syncs root moves to the layer draft. A node moved in both root branches, such as a
        // renamed local occupant, is moved in the layer master too, so it no longer blocks its path.
        pendingMoves.sort((a, b) => a.depth - b.depth);
        let moved = 0;
        const failed: Array<{ id: string; reason: string }> = [];
        pendingMoves.forEach(({ id, targetPath }) => {
            const current = layerMaster.get<Content>(id);
            if (!current || current._path === targetPath) {
                return;
            }
            try {
                if (layerMaster.move({ source: id, target: targetPath })) {
                    moved += 1;
                    return;
                }
            } catch (error) {
                logger.warning(`Could not move ${id} to ${targetPath} in ${repository}: ${error}`);
            }
            failed.push({ id, reason: 'MOVE_FAILED' });
        });

        // Parents must reach master before their children
        pending.sort((a, b) => a.depth - b.depth);
        let published = 0;
        for (let start = 0; start < pending.length; start += LAYER_BATCH_SIZE) {
            const result = layerDraft.push({
                keys: pending.slice(start, start + LAYER_BATCH_SIZE).map(({ id }) => id),
                target: 'master',
                resolve: false,
            });
            published += result.success.length;
            failed.push(...result.failed);
        }
        if (failed.length > 0) {
            logger.warning(
                `Could not publish ${failed.length} inherited nodes in ${repository}: ${JSON.stringify(failed.slice(0, 5))}`
            );
        }
        return { published, moved, failed: failed.length };
    });
};

const getImportAccessError = () => {
    if (!userIsAdmin()) {
        return jsonResponse(403, { message: 'System administrator access is required' });
    }
    if (!isCuratedImportEnabled()) {
        return jsonResponse(403, {
            message: 'Curated import requires an explicitly enabled localhost sandbox',
        });
    }
    return null;
};

export const getCuratedImportStatus = () =>
    getImportAccessError() ||
    jsonResponse(200, {
        environment: 'localhost',
        importEnabled: true,
        importInProgress: app.config.curatedImportInProgress === 'true',
    });

const runImportAction = (body: RequestBody) => {
    if (
        body.action === 'restore-metadata' &&
        body.repository &&
        body.branch &&
        Array.isArray(body.expectations)
    ) {
        return jsonResponse(
            200,
            restoreCuratedTargetMetadata({
                repository: body.repository,
                branch: body.branch,
                expectations: body.expectations,
            })
        );
    }
    if (body.action === 'configure-login') {
        return jsonResponse(200, configureLogin());
    }
    if (
        body.action === 'configure-projects' &&
        Array.isArray(body.applications) &&
        Array.isArray(body.projects)
    ) {
        validateApplications(body.applications);
        return jsonResponse(200, { projects: configureProjects(body.projects) });
    }
    if (
        body.action === 'prepare-project-import' &&
        typeof body.repository === 'string' &&
        isCuratedBranch(body.branch) &&
        Array.isArray(body.entries)
    ) {
        return jsonResponse(
            200,
            prepareProjectImport(
                body.repository,
                body.branch,
                body.entries,
                body.allowLocalRestructure === true
            )
        );
    }
    if (
        body.action === 'normalize-import-paths' &&
        typeof body.repository === 'string' &&
        isCuratedBranch(body.branch) &&
        Array.isArray(body.entries)
    ) {
        return jsonResponse(200, {
            normalizedPaths: normalizeImportPaths(body.repository, body.branch, body.entries),
        });
    }
    if (
        body.action === 'synchronize-published' &&
        typeof body.repository === 'string' &&
        Array.isArray(body.entries)
    ) {
        return jsonResponse(200, {
            synchronizedPublished: synchronizePublished(body.repository, body.entries),
        });
    }
    if (body.action === 'publish-inherited-layer-content' && typeof body.repository === 'string') {
        return jsonResponse(200, publishInheritedLayerContent(body.repository));
    }
    return jsonResponse(400, { message: 'Invalid curated export import action or payload' });
};

export const postCuratedImportAction = (req: Request) => {
    const accessError = getImportAccessError();
    if (accessError) {
        return accessError;
    }
    if (!isJsonRequest(req)) {
        return jsonResponse(415, { message: 'Content-Type must be application/json' });
    }
    if (!req.body) {
        return jsonResponse(400, { message: 'A JSON request body is required' });
    }

    let body: RequestBody;
    try {
        body = JSON.parse(req.body) as RequestBody;
        validateRequest(body);
        if (body.action === 'configure-projects' && Array.isArray(body.projects)) {
            validateProjects(body.projects);
        }
    } catch (error) {
        return jsonResponse(400, { message: `Invalid curated import request: ${error}` });
    }

    try {
        return runImportAction(body);
    } catch (error) {
        logger.error(`Curated export import failed: ${error}`);
        return jsonResponse(500, { message: `Curated export import failed: ${error}` });
    }
};
