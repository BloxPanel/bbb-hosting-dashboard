import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, ExternalLink, GitBranch, RefreshCw, Unlink } from "lucide-react";
import { useSite } from "./Site";
import { Badge, EmptyState, Modal } from "../components/ui";
import ErrorDisplay from "../components/ErrorDisplay";
import { DEMO } from "../services/api";
import {
  GITHUB_APP_INSTALL_URL,
  githubSync,
  validateGitHubAuthorizationUrl,
  validateSourceFolder,
  type GitHubConnection,
  type GitHubInstallation,
  type GitHubRepository,
} from "../services/githubSync";

type PendingAction =
  | "authorize"
  | "connect"
  | "settings"
  | "sync"
  | "disconnect"
  | null;

const STATUS_LABELS: Record<GitHubConnection["status"], string> = {
  disconnected: "Not connected",
  connected: "Connected",
  syncing: "Sync in progress",
  success: "Synced",
  unchanged: "No changes",
  failed: "Sync failed",
  conflict: "Conflict detected",
};

const FAILURE_MESSAGES: Record<string, string> = {
  GITHUB_REQUEST_FAILED: "GitHub could not be reached or returned an error.",
  REPOSITORY_TOO_LARGE: "The repository exceeds the supported sync size.",
  SYNC_CONFLICT:
    "A GitHub file and a built-in editor file were both changed. Resolve the file conflict before retrying.",
  STORAGE_QUOTA_EXCEEDED:
    "This sync would exceed the website's storage quota.",
};

const LEGACY_AUTHORIZATION_MESSAGE =
  "GitHub authorization required. BuiltByBuzz now uses a GitHub App to securely synchronize your repository. Authorize GitHub and select your existing repository to restore synchronization.";

function formatTimestamp(timestamp: number | null): string {
  if (timestamp === null) return "Never";
  const date = new Date(timestamp * 1000);
  return Number.isNaN(date.getTime())
    ? "Unavailable"
    : new Intl.DateTimeFormat(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      }).format(date);
}

export default function GitHubSync() {
  const site = useSite();
  if (DEMO)
    return (
      <EmptyState
        title="GitHub Sync is unavailable in the demo workspace"
        description="Connect a real website project to manage its GitHub repository."
      />
    );
  return <GitHubSyncPanel projectId={site.id} />;
}

function GitHubSyncPanel({ projectId }: { projectId: string }) {
  const [connection, setConnection] = useState<GitHubConnection | null>(null);
  const [installations, setInstallations] = useState<GitHubInstallation[]>([]);
  const [selectedInstallationId, setSelectedInstallationId] = useState("");
  const [repositories, setRepositories] = useState<GitHubRepository[]>([]);
  const [selectedRepositoryId, setSelectedRepositoryId] = useState("");
  const [loading, setLoading] = useState(true);
  const [repositoriesLoading, setRepositoriesLoading] = useState(false);
  const [statusError, setStatusError] = useState<unknown | null>(null);
  const [installationError, setInstallationError] = useState<unknown | null>(null);
  const [repositoryError, setRepositoryError] = useState<unknown | null>(null);
  const [actionError, setActionError] = useState<unknown | null>(null);
  const [pending, setPending] = useState<PendingAction>(null);
  const pendingRef = useRef<PendingAction>(null);
  const connectionRef = useRef(connection);
  connectionRef.current = connection;
  const [branchInput, setBranchInput] = useState("main");
  const [sourceFolderInput, setSourceFolderInput] = useState("");
  const [dailySync, setDailySync] = useState(false);
  const [fieldError, setFieldError] = useState("");
  const [editing, setEditing] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const loadRepositories = useCallback(
    async (installationId: number, preferredRepositoryId?: number | null) => {
      setRepositoriesLoading(true);
      setRepositoryError(null);
      setRepositories([]);
      setSelectedRepositoryId("");
      try {
        const result = await githubSync.repositories(installationId);
        if (result.installationId !== installationId)
          throw new Error(
            "The API returned repositories for a different GitHub installation.",
          );
        setRepositories(result.repositories);
        const preferred = preferredRepositoryId
          ? result.repositories.find(
              (repository) => repository.repositoryId === preferredRepositoryId,
            )
          : undefined;
        if (preferred) setSelectedRepositoryId(String(preferred.repositoryId));
      } catch (error) {
        setRepositoryError(error);
      } finally {
        setRepositoriesLoading(false);
      }
    },
    [],
  );

  const refreshStatus = useCallback(async () => {
    setLoading(true);
    setStatusError(null);
    setInstallationError(null);
    setRepositoryError(null);
    let currentConnection = connectionRef.current;
    try {
      const current = await githubSync.status(projectId);
      currentConnection = current;
      setConnection(current);
      setBranchInput(current.branch || "main");
      setSourceFolderInput(current.sourceFolder || "");
      setDailySync(current.dailySync);
    } catch (error) {
      setStatusError(error);
    }

    try {
      const available = await githubSync.installations();
      setInstallations(available);
      const preferredInstallation = currentConnection?.installationId ?? null;
      const selected =
        available.find(
          (installation) =>
            installation.installationId === preferredInstallation,
        ) ?? available[0];
      if (selected) {
        setSelectedInstallationId(String(selected.installationId));
        await loadRepositories(
          selected.installationId,
          preferredInstallation === selected.installationId
            ? (currentConnection?.repositoryId ?? null)
            : null,
        );
      } else {
        setSelectedInstallationId("");
        setRepositories([]);
        setSelectedRepositoryId("");
      }
    } catch (error) {
      setInstallationError(error);
    } finally {
      setLoading(false);
    }
  }, [loadRepositories, projectId]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (pending !== "sync") return;
    let active = true;
    let timer: number;
    const pollStatus = async () => {
      try {
        const current = await githubSync.status(projectId);
        if (active) {
          setConnection(current);
          setStatusError(null);
        }
      } catch (error) {
        if (active) setStatusError(error);
      }
      if (active) timer = window.setTimeout(pollStatus, 1500);
    };
    timer = window.setTimeout(pollStatus, 800);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [pending, projectId]);

  const runAction = async (
    action: Exclude<PendingAction, null>,
    operation: () => Promise<void>,
  ) => {
    if (pendingRef.current !== null) return;
    pendingRef.current = action;
    setPending(action);
    setActionError(null);
    try {
      await operation();
    } catch (error) {
      setActionError(error);
    } finally {
      pendingRef.current = null;
      setPending(null);
    }
  };

  const authorize = () =>
    runAction("authorize", async () => {
      const authorizationTab = window.open("about:blank", "_blank");
      if (!authorizationTab)
        throw new Error("Allow pop-ups to open GitHub authorization in a new tab.");
      authorizationTab.opener = null;
      try {
        const response = await githubSync.authorize();
        const authorizationUrl = validateGitHubAuthorizationUrl(
          response.authorizationUrl,
        );
        if (!authorizationUrl)
          throw new Error(
            "The API returned an authorization URL outside of https://github.com.",
          );
        authorizationTab.location.replace(authorizationUrl.href);
      } catch (error) {
        authorizationTab.close();
        throw error;
      }
    });

  const selectInstallation = async (value: string) => {
    setSelectedInstallationId(value);
    setSelectedRepositoryId("");
    const installationId = Number(value);
    if (Number.isSafeInteger(installationId) && installationId > 0)
      await loadRepositories(installationId);
    else {
      setRepositories([]);
      setRepositoryError(null);
    }
  };

  const saveConfiguration = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pendingRef.current !== null) return;
    const repository = repositories.find(
      (item) => String(item.repositoryId) === selectedRepositoryId,
    );
    const installation = installations.find(
      (item) => String(item.installationId) === selectedInstallationId,
    );
    const folderError = validateSourceFolder(sourceFolderInput);
    if (!installation || !repository) {
      setFieldError("Select an authorized GitHub repository.");
      return;
    }
    if (folderError) {
      setFieldError(folderError);
      return;
    }
    if (!branchInput.trim()) {
      setFieldError("Enter the branch to synchronize.");
      return;
    }
    setFieldError("");
    const action = connection?.connected ? "settings" : "connect";
    void runAction(action, async () => {
      const updated = await githubSync.connect(projectId, {
        repository_url: repository.url,
        installation_id: installation.installationId,
        repository_id: repository.repositoryId,
        branch: branchInput.trim(),
        source_folder: sourceFolderInput.trim(),
        daily_sync: dailySync,
      });
      setConnection(updated);
      setBranchInput(updated.branch || "main");
      setSourceFolderInput(updated.sourceFolder || "");
      setDailySync(updated.dailySync);
      setSelectedInstallationId(String(installation.installationId));
      setSelectedRepositoryId(String(repository.repositoryId));
      setEditing(false);
    });
  };

  const syncNow = () =>
    installationAvailable &&
    runAction("sync", async () => {
      try {
        const result = await githubSync.syncNow(projectId);
        setConnection((current) =>
          current
            ? {
                ...current,
                status: result.status,
                lastDeployedCommit: result.deployedCommit,
                lastCheckAt: result.lastCheckAt,
                lastSuccessAt: result.lastSuccessAt,
                failureReason: null,
              }
            : current,
        );
      } catch (error) {
        try {
          setConnection(await githubSync.status(projectId));
        } catch (statusFailure) {
          setStatusError(statusFailure);
        }
        throw error;
      }
    });

  const disconnect = () =>
    runAction("disconnect", async () => {
      const disconnected = await githubSync.disconnect(projectId);
      setConnection(disconnected);
      setBranchInput("main");
      setSourceFolderInput("");
      setDailySync(false);
      setEditing(false);
      setConfirmDisconnect(false);
    });

  const busy = pending !== null;
  const requiresAuthorization =
    connection?.authorizationRequired === true ||
    (connection?.connected === true &&
      (connection.installationId === null ||
        connection.repositoryId === null));
  const connected =
    connection?.connected === true &&
    !requiresAuthorization &&
    connection.installationId !== null &&
    connection.repositoryId !== null;
  const installationAvailable =
    connected &&
    installations.some(
      (installation) =>
        installation.installationId === connection.installationId,
    );
  const failureMessage = connection?.failureReason
    ? FAILURE_MESSAGES[connection.failureReason] ||
      `The last sync failed (${connection.failureReason.replaceAll("_", " ").toLowerCase()}).`
    : null;
  const activeInstallation = installations.find(
    (item) =>
      item.installationId ===
      (connected ? connection.installationId : Number(selectedInstallationId)),
  );

  return (
    <section className="card padded github-sync-panel">
      <div className="github-sync-heading">
        <div className="github-sync-title">
          <GitBranch className="cyan" size={22} />
          <div>
            <h2>GitHub Sync</h2>
            <p>
              Securely synchronize public repositories using the BuiltByBuzz
              GitHub App.
            </p>
          </div>
        </div>
        <button
          className="secondary github-sync-refresh"
          type="button"
          onClick={() => void refreshStatus()}
          disabled={loading || busy}
        >
          <RefreshCw size={15} />
          Refresh connection
        </button>
        {!installationAvailable && (
          <small className="github-sync-wide">
            The configured GitHub App installation is unavailable.
            Refresh the connection or authorize an available
            installation before syncing.
          </small>
        )}
      </div>

      <div className="warning github-conflict-warning" role="note">
        <AlertTriangle size={18} />
        <div>
          <strong>Editor and GitHub files can conflict.</strong>
          <p>
            If the same file changes in GitHub and BBB’s built-in editor, sync
            stops without publishing a partial update. Preserve any local edit
            under another path, delete the conflicting managed file in the file
            manager, then retry. Disconnecting this project keeps its deployed
            files and does not uninstall the GitHub App.
          </p>
        </div>
      </div>

      {actionError !== null && (
        <div className="github-sync-error">
          <ErrorDisplay error={actionError} title="GitHub Sync" />
        </div>
      )}
      {statusError !== null && (
        <div className="github-sync-error">
          <ErrorDisplay error={statusError} title="GitHub Sync status" />
        </div>
      )}
      {installationError !== null && (
        <div className="github-sync-error">
          <ErrorDisplay error={installationError} title="GitHub connection" />
        </div>
      )}
      {repositoryError !== null && (
        <div className="github-sync-error">
          <ErrorDisplay error={repositoryError} title="GitHub repositories" />
        </div>
      )}

      {loading ? (
        <div className="github-sync-loading" role="status">
          Loading GitHub connection…
        </div>
      ) : (
        <>
          {installations.length === 0 && (
            <div className="github-sync-intro-block">
              <p>
                Install the BuiltByBuzz GitHub App on the public repositories
                you want to synchronize, then authorize your GitHub account.
                Private repositories are not supported.
              </p>
              <div className="github-sync-actions">
                <a
                  className="primary github-sync-button"
                  href={GITHUB_APP_INSTALL_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={15} />
                  Install GitHub App
                </a>
                <button
                  className="secondary"
                  type="button"
                  onClick={() => void authorize()}
                  disabled={busy}
                >
                  {pending === "authorize" ? "Opening GitHub…" : "Authorize GitHub"}
                </button>
              </div>
            </div>
          )}

          {installations.length > 0 && (
            <div className="github-sync-account-row">
              {connected && !editing ? (
                <span>
                  Connected GitHub account:{" "}
                  {activeInstallation?.accountLogin || "Authorized account"}
                </span>
              ) : installations.length > 1 ? (
                <label className="github-sync-installation-select">
                  GitHub account
                  <select
                    value={selectedInstallationId}
                    onChange={(event) =>
                      void selectInstallation(event.currentTarget.value)
                    }
                    disabled={busy || repositoriesLoading}
                  >
                    {installations.map((installation) => (
                      <option
                        key={installation.installationId}
                        value={installation.installationId}
                      >
                        {installation.accountLogin}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <span>
                  Connected GitHub account:{" "}
                  {installations[0].accountLogin}
                </span>
              )}
              {(!connected || editing) && (
                <button
                  className="secondary github-sync-refresh-repositories"
                  type="button"
                  onClick={() => {
                    const installationId = Number(selectedInstallationId);
                    if (Number.isSafeInteger(installationId))
                      void loadRepositories(installationId);
                  }}
                  disabled={
                    !selectedInstallationId || repositoriesLoading || busy
                  }
                >
                  <RefreshCw size={15} />
                  {repositoriesLoading ? "Refreshing…" : "Refresh repositories"}
                </button>
              )}
            </div>
          )}

          {connection && (
            <>
              {requiresAuthorization && (
                <div className="github-sync-legacy-message" role="status">
                  <strong>{LEGACY_AUTHORIZATION_MESSAGE}</strong>
                  <p>
                    Existing repository and synchronization settings are
                    preserved until you save an authorized selection.
                  </p>
                  {installations.length > 0 && (
                    <div className="github-sync-actions">
                      <button
                        className="secondary"
                        type="button"
                        onClick={() => void authorize()}
                        disabled={busy}
                      >
                        {pending === "authorize"
                          ? "Opening GitHub…"
                          : "Authorize GitHub"}
                      </button>
                      {!editing && (
                        <button
                          className="secondary"
                          type="button"
                          onClick={() => setEditing(true)}
                          disabled={busy}
                        >
                          Select repository to restore
                        </button>
                      )}
                    </div>
                  )}
                  {installations.length === 0 && (
                    <div className="github-sync-actions">
                      <a
                        className="primary github-sync-button"
                        href={GITHUB_APP_INSTALL_URL}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <ExternalLink size={15} />
                        Install GitHub App
                      </a>
                      <button
                        className="secondary"
                        type="button"
                        onClick={() => void authorize()}
                        disabled={busy}
                      >
                        {pending === "authorize"
                          ? "Opening GitHub…"
                          : "Authorize GitHub"}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {connection.connected && (
                <>
                  <div className="github-sync-status-row">
                    <div className="github-sync-status">
                      <span>Synchronization status</span>
                      <Badge
                        value={connection.status}
                        label={
                          requiresAuthorization
                            ? "Authorization required"
                            : STATUS_LABELS[connection.status]
                        }
                      />
                    </div>
                    <span className="github-sync-mode">
                      {connection.dailySync
                        ? "Daily synchronization enabled"
                        : "Manual synchronization only"}
                    </span>
                  </div>

                  {failureMessage && (
                    <div
                      className={`github-sync-failure ${connection.status === "conflict" ? "conflict" : ""}`}
                      role="status"
                    >
                      {failureMessage}
                    </div>
                  )}

                  {(pending === "sync" || connection.status === "syncing") && (
                    <div className="github-sync-progress" role="status">
                      <span>
                        Checking the repository and preparing website files…
                      </span>
                      <progress aria-label="GitHub synchronization in progress" />
                      <small>
                        The API reports synchronization state, not per-file
                        percentage.
                      </small>
                    </div>
                  )}

                  <dl className="github-sync-details">
                    <div>
                      <dt>Public repository</dt>
                      <dd className="github-sync-value">
                        {connection.repository || "Unavailable"}
                      </dd>
                    </div>
                    <div>
                      <dt>Branch</dt>
                      <dd>{connection.branch || "Repository default"}</dd>
                    </div>
                    <div>
                      <dt>Website source folder</dt>
                      <dd>{connection.sourceFolder || "Repository root"}</dd>
                    </div>
                    <div>
                      <dt>Daily synchronization</dt>
                      <dd>{connection.dailySync ? "Enabled" : "Disabled"}</dd>
                    </div>
                    <div>
                      <dt>Last deployed commit</dt>
                      <dd className="github-sync-commit">
                        {connection.lastDeployedCommit ||
                          "No commit deployed yet"}
                      </dd>
                    </div>
                    <div>
                      <dt>Last synchronization attempt</dt>
                      <dd>{formatTimestamp(connection.lastCheckAt)}</dd>
                    </div>
                    <div>
                      <dt>Last successful synchronization</dt>
                      <dd>{formatTimestamp(connection.lastSuccessAt)}</dd>
                    </div>
                  </dl>

                  {!editing && connected && (
                    <div className="github-sync-actions github-sync-wide">
                      <button
                        className="secondary"
                        type="button"
                        onClick={() => setEditing(true)}
                        disabled={busy}
                      >
                        Edit configuration
                      </button>
                      <button
                        className="secondary"
                        type="button"
                        onClick={() => void syncNow()}
                        disabled={busy || !installationAvailable}
                        title={
                          installationAvailable
                            ? undefined
                            : "The configured GitHub App installation is unavailable. Refresh the connection or authorize an available installation."
                        }
                      >
                        <RefreshCw size={15} />
                        {pending === "sync" ? "Syncing…" : "Sync Now"}
                      </button>
                      <button
                        className="danger github-sync-disconnect"
                        type="button"
                        onClick={() => setConfirmDisconnect(true)}
                        disabled={busy}
                      >
                        <Unlink size={15} />
                        Disconnect
                      </button>
                    </div>
                  )}

                  {requiresAuthorization && (
                    <div className="github-sync-actions github-sync-wide">
                      <button
                        className="secondary"
                        type="button"
                        disabled
                        title="Authorize GitHub and select the repository to restore synchronization."
                      >
                        Sync unavailable until authorization
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {installations.length > 0 &&
            (!connection?.connected || editing) && (
              <form className="github-sync-form" onSubmit={saveConfiguration}>
                <p className="github-sync-intro github-sync-wide">
                  Select a repository that the BuiltByBuzz GitHub App is
                  authorized to access. Only public repositories are supported.
                </p>
                <label className="github-sync-wide">
                  Authorized repository
                  <select
                    value={selectedRepositoryId}
                    onChange={(event) =>
                      setSelectedRepositoryId(event.currentTarget.value)
                    }
                    required
                    disabled={
                      busy ||
                      repositoriesLoading ||
                      repositories.length === 0
                    }
                  >
                    <option value="">Select a repository</option>
                    {repositories.map((repository) => (
                      <option
                        key={repository.repositoryId}
                        value={repository.repositoryId}
                      >
                        {repository.owner}/{repository.name}
                      </option>
                    ))}
                  </select>
                  {!repositoriesLoading && repositories.length === 0 && (
                    <small>
                      No authorized repositories found. Install the app on a
                      public repository, then refresh.
                    </small>
                  )}
                </label>
                <label>
                  Branch name
                  <input
                    value={branchInput}
                    onChange={(event) =>
                      setBranchInput(event.currentTarget.value)
                    }
                    required
                    maxLength={255}
                    disabled={busy}
                  />
                  <small>
                    Enter a branch name; the API verifies it against the
                    repository.
                  </small>
                </label>
                <label>
                  Website source folder
                  <input
                    value={sourceFolderInput}
                    onChange={(event) =>
                      setSourceFolderInput(event.currentTarget.value)
                    }
                    placeholder="Repository root"
                    maxLength={1024}
                    disabled={busy}
                  />
                  <small>
                    Optional repository-relative folder; leave blank to use the
                    root.
                  </small>
                </label>
                <label className="github-sync-checkbox github-sync-wide">
                  <input
                    type="checkbox"
                    checked={dailySync}
                    onChange={(event) =>
                      setDailySync(event.currentTarget.checked)
                    }
                    disabled={busy}
                  />
                  <span>
                    Enable daily synchronization
                    <small>
                      Off means manual-only. Daily checks deploy static files;
                      they do not run builds or install packages.
                    </small>
                  </span>
                </label>
                {fieldError && (
                  <p className="form-error github-sync-wide" role="alert">
                    {fieldError}
                  </p>
                )}
                <div className="github-sync-actions github-sync-wide">
                  <button
                    className="primary"
                    type="submit"
                    disabled={busy || repositoriesLoading}
                  >
                    {pending === "settings"
                      ? "Saving…"
                      : pending === "connect"
                        ? "Connecting…"
                        : connection?.connected
                          ? "Save configuration"
                          : "Save configuration"}
                  </button>
                  {connection?.connected && editing && (
                    <button
                      className="secondary"
                      type="button"
                      onClick={() => setEditing(false)}
                      disabled={busy}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </form>
            )}

          {pending === "sync" && !connected && (
            <div className="github-sync-progress" role="status">
              Checking the repository…
              <progress aria-label="GitHub synchronization in progress" />
            </div>
          )}
        </>
      )}

      {confirmDisconnect && (
        <Modal
          title="Disconnect GitHub repository?"
          onClose={() => {
            if (!busy) setConfirmDisconnect(false);
          }}
          closeDisabled={busy}
        >
          <p>
            Future GitHub checks will stop. The files currently deployed to this
            website will remain live and editable. This only disconnects this
            project; it does not uninstall the GitHub App.
          </p>
          <div className="modal-actions">
            <button
              className="secondary"
              type="button"
              onClick={() => setConfirmDisconnect(false)}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              className="danger"
              type="button"
              onClick={() => void disconnect()}
              disabled={busy}
            >
              {pending === "disconnect" ? "Disconnecting…" : "Disconnect"}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
