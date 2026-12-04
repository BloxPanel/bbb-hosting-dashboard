import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  githubSync,
  parseGitHubConnection,
  parseGitHubSyncResult,
  validateRepositoryName,
  validateSourceFolder,
  validateGitHubAuthorizationUrl,
} from "./githubSync";

const origin = "https://api.builtbybuzz.dev";
const projectId = "project_1";
const mockFetch = vi.fn<typeof fetch>();

const connectedPayload = {
  success: true,
  github: {
    connected: true,
    repository: "https://github.com/acme/portfolio",
    installation_id: 12345678,
    repository_id: 987654321,
    authorization_required: false,
    branch: "main",
    source_folder: "website",
    daily_sync: false,
    status: "success",
    last_deployed_commit: "0123456789abcdef0123456789abcdef01234567",
    last_check_at: 1794412800,
    last_success_at: 1794412800,
    failure_reason: null,
  },
};

function reply(payload: unknown, status = 200) {
  mockFetch.mockResolvedValueOnce(
    new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

beforeEach(() => {
  vi.stubEnv("VITE_API_BASE_URL", origin);
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("GitHub Sync API", () => {
  it("reads a project connection using the documented no-store cookie route", async () => {
    reply(connectedPayload);
    expect(await githubSync.status(projectId)).toMatchObject({
      connected: true,
      repository: "https://github.com/acme/portfolio",
      sourceFolder: "website",
      lastDeployedCommit: "0123456789abcdef0123456789abcdef01234567",
      lastCheckAt: 1794412800,
    });
    const [url, init] = mockFetch.mock.calls[0];
    expect(String(url)).toBe(
      `${origin}/v1/projects/${projectId}/github`,
    );
    expect(init).toMatchObject({
      method: "GET",
      credentials: "include",
      cache: "no-store",
      redirect: "error",
    });
  });

  it("connects with exactly the documented JSON fields", async () => {
    reply(connectedPayload);
    await githubSync.connect(projectId, {
      repository_url: "https://github.com/acme/portfolio",
      installation_id: 12345678,
      repository_id: 987654321,
      branch: "main",
      source_folder: "website",
      daily_sync: true,
    });
    const [url, init] = mockFetch.mock.calls[0];
    expect(String(url)).toBe(
      `${origin}/v1/projects/${projectId}/github`,
    );
    expect(init).toMatchObject({
      method: "PUT",
      credentials: "include",
      cache: "no-store",
      redirect: "error",
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      repository_url: "https://github.com/acme/portfolio",
      installation_id: 12345678,
      repository_id: 987654321,
      branch: "main",
      source_folder: "website",
      daily_sync: true,
    });
  });

  it("starts a manual sync without inventing a request body", async () => {
    reply({
      sync: {
        status: "unchanged",
        deployed_commit: "0123456789abcdef0123456789abcdef01234567",
        last_check_at: 1794412800,
        last_success_at: 1794412800,
      },
    });
    expect(await githubSync.syncNow(projectId)).toEqual({
      status: "unchanged",
      deployedCommit: "0123456789abcdef0123456789abcdef01234567",
      lastCheckAt: 1794412800,
      lastSuccessAt: 1794412800,
    });
    const [url, init] = mockFetch.mock.calls[0];
    expect(String(url)).toBe(
      `${origin}/v1/projects/${projectId}/github/sync`,
    );
    expect(init).toMatchObject({
      method: "POST",
      credentials: "include",
      cache: "no-store",
      redirect: "error",
    });
    expect(init?.body).toBeUndefined();
  });

  it("preserves backend synchronization failures and incident metadata", async () => {
    reply(
      {
        success: false,
        error: "GITHUB_SYNC_FAILED",
        code: 1007,
        message:
          "The GitHub repository could not be synchronized. Please try again later.",
        reference: "BBB-GIT-8F2A91C74D60",
        incidentRecorded: false,
      },
      503,
    );
    await expect(githubSync.syncNow(projectId)).rejects.toMatchObject({
      status: 503,
      identifier: "GITHUB_SYNC_FAILED",
      bbbCode: 1007,
      reference: "BBB-GIT-8F2A91C74D60",
      incidentRecorded: false,
    });
  });

  it("initiates authorization through the authenticated endpoint without a body", async () => {
    reply({
      success: true,
      authorization_url:
        "https://github.com/login/oauth/authorize?client_id=example",
      installation_url:
        "https://github.com/apps/builtbybuzz-hosting/installations/new",
    });
    expect(await githubSync.authorize()).toMatchObject({
      authorizationUrl:
        "https://github.com/login/oauth/authorize?client_id=example",
      installationUrl:
        "https://github.com/apps/builtbybuzz-hosting/installations/new",
    });
    const [url, init] = mockFetch.mock.calls[0];
    expect(String(url)).toBe(`${origin}/v1/github/authorize`);
    expect(init).toMatchObject({
      method: "POST",
      credentials: "include",
      cache: "no-store",
      redirect: "error",
    });
    expect(init?.body).toBeUndefined();
  });

  it("surfaces failed authorization initiation", async () => {
    reply(
      {
        success: false,
        error: "UNAUTHORIZED",
        code: 1002,
        message: "Please sign in to continue.",
        reference: "BBB-AUTH-8F2A91C74D60",
        incidentRecorded: true,
      },
      401,
    );
    await expect(githubSync.authorize()).rejects.toMatchObject({
      status: 401,
      identifier: "UNAUTHORIZED",
      bbbCode: 1002,
      reference: "BBB-AUTH-8F2A91C74D60",
      incidentRecorded: true,
    });
    expect(mockFetch.mock.calls[0][1]).toMatchObject({
      credentials: "include",
    });
  });

  it("preserves unfamiliar GitHub backend codes, messages, and incident metadata", async () => {
    reply(
      {
        success: false,
        error: "GITHUB_INSTALLATION_REVOKED",
        code: 7001,
        message: "The GitHub App installation is no longer available.",
        reference: "BBB-GIT-8F2A91C74D60",
        incidentRecorded: false,
      },
      403,
    );
    await expect(githubSync.installations()).rejects.toMatchObject({
      status: 403,
      identifier: "GITHUB_INSTALLATION_REVOKED",
      bbbCode: 7001,
      message: "The GitHub App installation is no longer available.",
      reference: "BBB-GIT-8F2A91C74D60",
      incidentRecorded: false,
    });
  });

  it("treats an empty authorized installation list as a normal result", async () => {
    reply({ success: true, installations: [] });
    expect(await githubSync.installations()).toEqual([]);
    expect(String(mockFetch.mock.calls[0][0])).toBe(
      `${origin}/v1/github/installations`,
    );
    expect(mockFetch.mock.calls[0][1]).toMatchObject({
      method: "GET",
      credentials: "include",
      cache: "no-store",
    });
  });

  it("loads authorized installations and repositories through the backend", async () => {
    reply({
      success: true,
      installations: [
        {
          installation_id: 12345678,
          github_account_login: "example-user",
          verified_at: 1796400000,
          updated_at: 1796400000,
        },
      ],
    });
    expect(await githubSync.installations()).toEqual([
      { installationId: 12345678, accountLogin: "example-user" },
    ]);
    reply({
      success: true,
      installation_id: 12345678,
      repositories: [
        {
          repository_id: 987654321,
          repository_owner: "example-user",
          repository_name: "example-website",
          repository_url: "https://github.com/example-user/example-website",
          verified_at: 1796400000,
        },
      ],
    });
    expect(await githubSync.repositories(12345678)).toEqual({
      installationId: 12345678,
      repositories: [
        {
          repositoryId: 987654321,
          owner: "example-user",
          name: "example-website",
          url: "https://github.com/example-user/example-website",
        },
      ],
    });
    expect(String(mockFetch.mock.calls[0][0])).toBe(
      `${origin}/v1/github/installations`,
    );
    expect(String(mockFetch.mock.calls[1][0])).toBe(
      `${origin}/v1/github/repositories?installation_id=12345678`,
    );
    for (const [, init] of mockFetch.mock.calls)
      expect(init).toMatchObject({ credentials: "include" });
  });

  it("marks legacy project configuration as requiring authorization", () => {
    expect(
      parseGitHubConnection({
        success: true,
        github: {
          connected: true,
          repository: "https://github.com/example-user/example-website",
          branch: "main",
          source_folder: "",
          daily_sync: true,
          status: "connected",
          last_deployed_commit: null,
          last_check_at: null,
          last_success_at: null,
          failure_reason: null,
        },
      }),
    ).toMatchObject({
      connected: true,
      installationId: null,
      repositoryId: null,
      authorizationRequired: true,
      repository: "https://github.com/example-user/example-website",
    });
  });

  it("validates GitHub authorization URLs before navigation", () => {
    expect(
      validateGitHubAuthorizationUrl(
        "https://github.com/login/oauth/authorize?state=opaque",
      )?.origin,
    ).toBe("https://github.com");
    for (const url of [
      "http://github.com/login",
      "https://github.com.evil.example/login",
      "https://user@github.com/login",
      "javascript:alert(1)",
    ])
      expect(validateGitHubAuthorizationUrl(url)).toBeNull();
  });

  it("disconnects through the documented DELETE route", async () => {
    reply({
      success: true,
      github: {
        connected: false,
        repository: null,
        branch: null,
        source_folder: null,
        daily_sync: false,
        status: "disconnected",
        last_deployed_commit: null,
        last_check_at: null,
        last_success_at: null,
        failure_reason: null,
      },
    });
    expect(await githubSync.disconnect(projectId)).toMatchObject({
      connected: false,
      status: "disconnected",
      repository: null,
    });
    expect(String(mockFetch.mock.calls[0][0])).toBe(
      `${origin}/v1/projects/${projectId}/github`,
    );
    expect(mockFetch.mock.calls[0][1]).toMatchObject({
      method: "DELETE",
      credentials: "include",
      cache: "no-store",
    });
  });

  it("rejects malformed responses and invalid project IDs", async () => {
    expect(() => parseGitHubConnection({ success: true, github: {} })).toThrow(
      /invalid GitHub/,
    );
    expect(() => parseGitHubSyncResult({ success: true, sync: {} })).toThrow(
      /invalid GitHub sync result status/,
    );
    await expect(githubSync.status("project/1")).rejects.toThrow(
      /project ID is invalid/,
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe("GitHub Sync input validation", () => {
  it("requires a public repository in owner/repo form", () => {
    expect(validateRepositoryName("acme/portfolio")).toBeNull();
    expect(validateRepositoryName(" acme/portfolio.git ")).toBeNull();
    expect(validateRepositoryName("")).toMatch(/owner\/repo/);
    expect(validateRepositoryName("https://github.com/acme/portfolio")).toMatch(
      /owner\/repo/,
    );
    expect(validateRepositoryName("acme/portfolio/tree/main")).toMatch(
      /owner\/repo/,
    );
  });

  it("accepts a repository-relative folder or the empty root selection", () => {
    expect(validateSourceFolder("")).toBeNull();
    expect(validateSourceFolder("website/src")).toBeNull();
    expect(validateSourceFolder("/website")).toMatch(/without leading/);
    expect(validateSourceFolder("website/")).toMatch(/without leading/);
    expect(validateSourceFolder("website/../private")).toMatch(
      /without leading/,
    );
  });
});
