import { api } from "./api";

export const GITHUB_APP_INSTALL_URL =
  "https://github.com/apps/builtbybuzz-hosting/installations/new";

export type GitHubSyncStatus =
  | "disconnected"
  | "connected"
  | "syncing"
  | "success"
  | "unchanged"
  | "failed"
  | "conflict";

export interface GitHubConnection {
  connected: boolean;
  repository: string | null;
  installationId: number | null;
  repositoryId: number | null;
  authorizationRequired: boolean;
  branch: string | null;
  sourceFolder: string | null;
  dailySync: boolean;
  status: GitHubSyncStatus;
  lastDeployedCommit: string | null;
  lastCheckAt: number | null;
  lastSuccessAt: number | null;
  failureReason: string | null;
}

export interface GitHubConnectionInput {
  repository_url: string;
  installation_id: number;
  repository_id: number;
  branch: string;
  source_folder: string;
  daily_sync: boolean;
}

export interface GitHubInstallation {
  installationId: number;
  accountLogin: string;
}

export interface GitHubRepository {
  repositoryId: number;
  owner: string;
  name: string;
  url: string;
}

export interface GitHubAuthorization {
  authorizationUrl: string;
  installationUrl: string;
}

export interface GitHubSyncResult {
  status: "success" | "unchanged";
  deployedCommit: string;
  lastCheckAt: number | null;
  lastSuccessAt: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredBoolean(
  value: unknown,
  field: string,
): boolean {
  if (typeof value !== "boolean")
    throw new Error(`The API returned an invalid GitHub ${field}.`);
  return value;
}

function nullableString(
  value: unknown,
  field: string,
): string | null {
  if (value === null) return null;
  if (typeof value === "string") return value;
  throw new Error(`The API returned an invalid GitHub ${field}.`);
}

function nullableTimestamp(
  value: unknown,
  field: string,
): number | null {
  if (value === null) return null;
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0
  )
    return value;
  throw new Error(`The API returned an invalid GitHub ${field}.`);
}

function positiveSafeInteger(value: unknown, field: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0
  )
    throw new Error(`The API returned an invalid GitHub ${field}.`);
  return value;
}

function nullableId(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  return positiveSafeInteger(value, field);
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new Error(`The API returned an invalid GitHub ${field}.`);
  return value;
}

const syncStatuses = new Set<GitHubSyncStatus>([
  "disconnected",
  "connected",
  "syncing",
  "success",
  "unchanged",
  "failed",
  "conflict",
]);

export function parseGitHubConnection(payload: unknown): GitHubConnection {
  if (!isRecord(payload) || payload.success !== true || !isRecord(payload.github))
    throw new Error("The API returned an unexpected GitHub Sync response.");

  const github = payload.github;
  if (
    typeof github.status !== "string" ||
    !syncStatuses.has(github.status as GitHubSyncStatus)
  )
    throw new Error("The API returned an invalid GitHub Sync status.");

  const connected = requiredBoolean(github.connected, "connection state");
  const installationId = nullableId(
    github.installation_id,
    "installation ID",
  );
  const repositoryId = nullableId(github.repository_id, "repository ID");
  const repository = nullableString(github.repository, "repository");
  const authorizationRequired =
    github.authorization_required === undefined
      ? false
      : requiredBoolean(
          github.authorization_required,
          "authorization requirement",
        );

  return {
    connected,
    repository,
    installationId,
    repositoryId,
    authorizationRequired:
      authorizationRequired ||
      ((connected || repository !== null) &&
        (installationId === null || repositoryId === null)),
    branch: nullableString(github.branch, "branch"),
    sourceFolder: nullableString(github.source_folder, "source folder"),
    dailySync: requiredBoolean(github.daily_sync, "schedule"),
    status: github.status as GitHubSyncStatus,
    lastDeployedCommit: nullableString(
      github.last_deployed_commit,
      "deployed commit",
    ),
    lastCheckAt: nullableTimestamp(github.last_check_at, "last check time"),
    lastSuccessAt: nullableTimestamp(
      github.last_success_at,
      "last successful sync time",
    ),
    failureReason: nullableString(github.failure_reason, "failure reason"),
  };
}

export function parseGitHubInstallations(
  payload: unknown,
): GitHubInstallation[] {
  if (!isRecord(payload) || payload.success !== true || !Array.isArray(payload.installations))
    throw new Error("The API returned an unexpected GitHub installations response.");
  return payload.installations.map((value) => {
    if (!isRecord(value))
      throw new Error("The API returned an invalid GitHub installation.");
    return {
      installationId: positiveSafeInteger(
        value.installation_id,
        "installation ID",
      ),
      accountLogin: requiredString(value.github_account_login, "account name"),
    };
  });
}

export function parseGitHubRepositories(payload: unknown): {
  installationId: number;
  repositories: GitHubRepository[];
} {
  if (
    !isRecord(payload) ||
    payload.success !== true ||
    !Array.isArray(payload.repositories)
  )
    throw new Error("The API returned an unexpected GitHub repositories response.");
  const installationId = positiveSafeInteger(
    payload.installation_id,
    "installation ID",
  );
  const repositories = payload.repositories.map((value) => {
    if (!isRecord(value))
      throw new Error("The API returned an invalid GitHub repository.");
    const owner = requiredString(value.repository_owner, "repository owner");
    const name = requiredString(value.repository_name, "repository name");
    const url = requiredString(value.repository_url, "repository URL");
    const parsedUrl = new URL(url);
    if (
      parsedUrl.protocol !== "https:" ||
      parsedUrl.origin !== "https://github.com" ||
      parsedUrl.username ||
      parsedUrl.password ||
      parsedUrl.search ||
      parsedUrl.hash ||
      parsedUrl.pathname !== `/${owner}/${name}` ||
      validateRepositoryName(`${owner}/${name}`)
    )
      throw new Error("The API returned an invalid GitHub repository URL.");
    return {
      repositoryId: positiveSafeInteger(value.repository_id, "repository ID"),
      owner,
      name,
      url,
    };
  });
  return { installationId, repositories };
}

export function parseGitHubAuthorization(payload: unknown): GitHubAuthorization {
  if (!isRecord(payload) || payload.success !== true)
    throw new Error("The API returned an unexpected GitHub authorization response.");
  return {
    authorizationUrl: requiredString(
      payload.authorization_url,
      "authorization URL",
    ),
    installationUrl: requiredString(
      payload.installation_url,
      "installation URL",
    ),
  };
}

export function validateGitHubAuthorizationUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.origin === "https://github.com" &&
      !url.username &&
      !url.password
      ? url
      : null;
  } catch {
    return null;
  }
}

export function parseGitHubSyncResult(payload: unknown): GitHubSyncResult {
  if (
    !isRecord(payload) ||
    (payload.success !== undefined && payload.success !== true) ||
    !isRecord(payload.sync)
  )
    throw new Error("The API returned an unexpected GitHub sync result.");

  const sync = payload.sync;
  if (sync.status !== "success" && sync.status !== "unchanged")
    throw new Error("The API returned an invalid GitHub sync result status.");
  if (typeof sync.deployed_commit !== "string" || !sync.deployed_commit)
    throw new Error("The API returned an invalid deployed commit.");

  return {
    status: sync.status,
    deployedCommit: sync.deployed_commit,
    lastCheckAt: nullableTimestamp(sync.last_check_at, "last check time"),
    lastSuccessAt: nullableTimestamp(
      sync.last_success_at,
      "last successful sync time",
    ),
  };
}

export function validateRepositoryName(value: string): string | null {
  const repository = value.trim();
  const parts = repository.split("/");
  if (
    parts.length !== 2 ||
    parts.some(
      (part) =>
        !part ||
        part.length > 100 ||
        !/^[A-Za-z0-9._-]+$/.test(part) ||
        part === "." ||
        part === "..",
    )
  )
    return "Enter the public GitHub repository as owner/repo.";
  return null;
}

export function validateSourceFolder(value: string): string | null {
  const folder = value.trim();
  if (
    folder &&
    (folder.startsWith("/") ||
      folder.endsWith("/") ||
      folder.includes("\\") ||
      folder.split("/").some(
        (segment) =>
          !segment ||
          segment === "." ||
          segment === "..",
      ))
  )
    return "Enter a repository-relative folder without leading or trailing slashes.";
  return null;
}

export const githubSync = {
  authorize: async () =>
    parseGitHubAuthorization(
      await api<unknown>("github.authorize", { method: "POST" }),
    ),
  installations: async () =>
    parseGitHubInstallations(await api<unknown>("github.installations")),
  repositories: async (installationId: number) => {
    if (!Number.isSafeInteger(installationId) || installationId <= 0)
      throw new Error("The GitHub installation ID is invalid.");
    return parseGitHubRepositories(
      await api<unknown>("github.repositories", {}, [
        String(installationId),
      ]),
    );
  },
  status: async (projectId: string) =>
    parseGitHubConnection(
      await api<unknown>("github.status", {}, [projectId]),
    ),
  connect: async (projectId: string, input: GitHubConnectionInput) =>
    parseGitHubConnection(
      await api<unknown>(
        "github.connect",
        {
          method: "PUT",
          body: JSON.stringify(input),
        },
        [projectId],
      ),
    ),
  syncNow: async (projectId: string) =>
    parseGitHubSyncResult(
      await api<unknown>("github.sync", { method: "POST" }, [projectId]),
    ),
  disconnect: async (projectId: string) =>
    parseGitHubConnection(
      await api<unknown>(
        "github.disconnect",
        { method: "DELETE" },
        [projectId],
      ),
    ),
};
