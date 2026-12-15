import base64
import json
import os
from pathlib import Path
import subprocess
import unittest


REFRESH_WORKFLOW = Path(".github/workflows/refresh-trending.yml")
MANIFEST_WORKFLOW = Path(".github/workflows/update-app-manifest.yml")
PAGES_WORKFLOW = Path(".github/workflows/pages.yml")
PUBLISH_SKILL = Path(".codex/skills/publish-wk1995-github-io/SKILL.md")
PUBLISH_ASSETS = (
    Path(".codex/skills/publish-wk1995-github-io/assets/publish-apk-artifact.yml"),
    Path(".codex/skills/publish-wk1995-github-io/assets/publish-desktop-artifact.yml"),
)

RUN_BACKEND_ID = "ce7f54c7-61c7-4aae-887f-30da475f5f1a"
JOB_BACKEND_ID = "ca395085-040a-526b-2ce8-bdc85f692774"
EXPECTED_TWIRP_ENDPOINT = (
    "https://results-receiver.actions.githubusercontent.com"
    "/twirp/github.actions.results.api.v1.ArtifactService/ListArtifacts"
)


def make_runtime_jwt(scp: str | None = None) -> str:
    header = base64.urlsafe_b64encode(
        json.dumps({"alg": "HS256", "typ": "JWT"}).encode("utf-8")
    ).rstrip(b"=").decode("ascii")
    payload_obj = {} if scp is None else {"scp": scp}
    payload = base64.urlsafe_b64encode(
        json.dumps(payload_obj).encode("utf-8")
    ).rstrip(b"=").decode("ascii")
    return f"{header}.{payload}.signature"


def parse_manifest_workflow_steps(workflow_text: str) -> tuple[dict[str, str], list[dict]]:
    """Extract job-level env and ordered steps from update-app-manifest.yml without PyYAML."""
    lines = workflow_text.splitlines()
    job_env: dict[str, str] = {}
    steps: list[dict] = []

    in_job_env = False
    in_steps = False
    current_step: dict | None = None
    in_with = False
    block_key: str | None = None
    block_indent: int | None = None
    block_lines: list[str] = []

    def flush_block() -> None:
        nonlocal block_key, block_indent, block_lines
        if block_key is not None and current_step is not None:
            target = current_step["with"] if in_with else current_step
            target[block_key] = "\n".join(block_lines) + "\n"
        block_key = None
        block_indent = None
        block_lines = []

    for line in lines:
        stripped = line.strip()
        indent = len(line) - len(line.lstrip(" "))

        if block_key is not None:
            if stripped == "":
                block_lines.append("")
                continue
            if block_indent is None:
                block_indent = indent
            if indent >= block_indent:
                block_lines.append(line[block_indent:])
                continue
            flush_block()

        if not stripped or stripped.startswith("#"):
            continue

        if indent == 4 and stripped == "env:":
            in_job_env = True
            in_steps = False
            continue
        if indent == 4 and stripped == "steps:":
            in_job_env = False
            in_steps = True
            continue
        if indent <= 4:
            in_job_env = False
            if indent < 4:
                in_steps = False

        if in_job_env and indent == 6 and ":" in stripped:
            key, value = stripped.split(":", 1)
            job_env[key.strip()] = value.strip()
            continue

        if not in_steps:
            continue

        if indent == 6 and stripped.startswith("- "):
            current_step = {"with": {}}
            steps.append(current_step)
            in_with = False
            rest = stripped[2:].strip()
            if ":" in rest:
                key, value = rest.split(":", 1)
                current_step[key.strip()] = value.strip()
            continue

        if current_step is None:
            continue

        if indent == 8 and ":" in stripped:
            key, value = stripped.split(":", 1)
            key = key.strip()
            value = value.strip()
            if key == "with" and value == "":
                in_with = True
            else:
                in_with = False
                if value == "|":
                    block_key = key
                    block_indent = None
                    block_lines = []
                else:
                    current_step[key] = value
            continue

        if in_with and indent == 10 and ":" in stripped:
            key, value = stripped.split(":", 1)
            key = key.strip()
            value = value.strip()
            if value == "|":
                block_key = key
                block_indent = None
                block_lines = []
            else:
                current_step["with"][key] = value

    flush_block()
    return job_env, steps


def run_wait_script(
    script_source: str,
    responses: list[dict],
    env_overrides: dict[str, str | None] | None = None,
) -> dict:
    """Execute the workflow's Wait for Pages artifact JS script in Node with mocked fetch/timers."""
    env = {
        **os.environ,
        "PAGES_ARTIFACT_NAME": "github-pages-2",
        "ACTIONS_RESULTS_URL": "https://results-receiver.actions.githubusercontent.com/some/path",
        "ACTIONS_RUNTIME_TOKEN": make_runtime_jwt(
            f"Actions.ExampleScope Actions.Results:{RUN_BACKEND_ID}:{JOB_BACKEND_ID}"
        ),
    }
    if env_overrides:
        for key, value in env_overrides.items():
            if value is None:
                env.pop(key, None)
            else:
                env[key] = value

    harness = r"""
const fs = require('node:fs');
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const { scriptSource, responses } = input;

const requests = [];
const sleeps = [];
const logs = { info: [], warning: [], error: [], failed: [] };
let callIndex = 0;

const core = {
  info: (msg) => logs.info.push(String(msg)),
  warning: (msg) => logs.warning.push(String(msg)),
  error: (msg) => logs.error.push(String(msg)),
  setFailed: (msg) => logs.failed.push(String(msg)),
};

const mockSetTimeout = (cb, ms) => {
  sleeps.push(ms);
  cb();
  return 0;
};

const mockFetch = async (url, init = {}) => {
  requests.push({
    url: String(url),
    method: init.method || 'GET',
    headers: init.headers || {},
    body: init.body,
    hasSignal: Boolean(init.signal),
  });
  const spec = responses[Math.min(callIndex, responses.length - 1)];
  callIndex += 1;
  if (spec.networkError) {
    throw new Error(spec.networkError);
  }
  const bodyText = typeof spec.body === 'string' ? spec.body : JSON.stringify(spec.body ?? {});
  return new Response(bodyText, {
    status: spec.status ?? 200,
    headers: spec.headers || { 'content-type': 'application/json' },
  });
};

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

(async () => {
  try {
    const fn = new AsyncFunction('core', 'fetch', 'setTimeout', scriptSource);
    await fn(core, mockFetch, mockSetTimeout);
    const ok = logs.failed.length === 0;
    process.stdout.write(JSON.stringify({
      ok,
      error: ok ? null : logs.failed.join('\n'),
      requests,
      sleeps,
      logs,
    }));
  } catch (err) {
    process.stdout.write(JSON.stringify({
      ok: false,
      error: err?.message || String(err),
      requests,
      sleeps,
      logs,
    }));
  }
})();
"""
    proc = subprocess.run(
        ["node", "-e", harness],
        input=json.dumps({"scriptSource": script_source, "responses": responses}),
        env=env,
        text=True,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise AssertionError(
            f"Node test harness crashed (rc={proc.returncode})\nstdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
        )
    return json.loads(proc.stdout)


class RefreshTrendingWorkflowTest(unittest.TestCase):
    def _load_manifest_wait_script(self) -> str:
        workflow = MANIFEST_WORKFLOW.read_text(encoding="utf-8")
        _, steps = parse_manifest_workflow_steps(workflow)
        wait_step = next(step for step in steps if step.get("name") == "Wait for Pages artifact")
        script = wait_step["with"].get("script", "")
        self.assertTrue(script.strip(), "Wait for Pages artifact must define a script")
        return script

    def test_refresh_trending_updates_page_branch_without_touching_main(self):
        workflow = REFRESH_WORKFLOW.read_text(encoding="utf-8")

        self.assertIn("branches: [main]", workflow)
        self.assertIn("contents: write", workflow)
        self.assertIn("actions: write", workflow)
        self.assertIn("PAGE_BRANCH: page", workflow)
        self.assertIn("cancel-in-progress: false", workflow)
        merge_command = 'git merge origin/main -m "[home][mac-min] 同步 main 到 page"'
        self.assertIn(merge_command, workflow)
        self.assertLess(
            workflow.index('git config user.name "github-actions[bot]"'),
            workflow.index(merge_command),
        )
        self.assertIn("python scripts/update_trending.py --since daily --limit 6", workflow)
        self.assertIn('git push origin "$PAGE_BRANCH"', workflow)
        self.assertIn("gh workflow run update-app-manifest.yml --ref main", workflow)
        self.assertNotIn("git push --force", workflow)
        self.assertNotIn("pull-requests: write", workflow)
        self.assertNotIn("peter-evans/create-pull-request@", workflow)
        self.assertNotIn("actions/upload-pages-artifact@", workflow)
        self.assertNotIn("actions/deploy-pages@", workflow)

    def test_manifest_uses_page_content_but_deploys_from_allowed_main_ref(self):
        workflow = MANIFEST_WORKFLOW.read_text(encoding="utf-8")
        job_env, steps = parse_manifest_workflow_steps(workflow)

        self.assertIn("on:\n  workflow_dispatch:", workflow)
        self.assertNotIn("push:", workflow)
        self.assertIn("if: github.ref_name == 'main'", workflow)
        self.assertIn("ref: page", workflow)
        self.assertIn("APP_MANIFEST_VERSION_NAME=page-", workflow)
        self.assertIn("python scripts/generate_app_manifest.py", workflow)
        self.assertIn("git push origin HEAD:page", workflow)
        self.assertNotIn("actions: read", workflow)
        self.assertNotIn("gh api", workflow)
        self.assertNotIn("TARGET_BRANCH", workflow)
        self.assertNotIn("APP_MANIFEST_VERSION_NAME=main-", workflow)

        self.assertEqual(
            job_env.get("PAGES_ARTIFACT_NAME"),
            "github-pages-${{ github.run_attempt }}",
        )

        step_names = [step.get("name") for step in steps]
        self.assertEqual(
            step_names,
            [
                "Checkout page",
                "Prepare page version",
                "Set up Python",
                "Generate app manifest",
                "Commit manifest to page",
                "Configure Pages",
                "Upload Pages artifact",
                "Wait for Pages artifact",
                "Deploy Pages",
            ],
        )

        by_name = {step["name"]: step for step in steps}
        self.assertEqual(by_name["Configure Pages"]["uses"], "actions/configure-pages@v6")
        self.assertEqual(by_name["Upload Pages artifact"]["uses"], "actions/upload-pages-artifact@v5")
        self.assertEqual(by_name["Upload Pages artifact"]["with"].get("path"), ".")
        self.assertEqual(
            by_name["Upload Pages artifact"]["with"].get("name"),
            "${{ env.PAGES_ARTIFACT_NAME }}",
        )
        self.assertEqual(by_name["Wait for Pages artifact"]["uses"], "actions/github-script@v9")
        self.assertEqual(by_name["Deploy Pages"]["uses"], "actions/deploy-pages@v5")
        self.assertEqual(by_name["Deploy Pages"].get("id"), "deployment")
        self.assertEqual(
            by_name["Deploy Pages"]["with"].get("artifact_name"),
            "${{ env.PAGES_ARTIFACT_NAME }}",
        )

    def test_wait_script_succeeds_immediately_when_target_artifact_is_visible(self):
        script = self._load_manifest_wait_script()
        token = make_runtime_jwt(f"Actions.Results:{RUN_BACKEND_ID}:{JOB_BACKEND_ID}")

        result = run_wait_script(
            script,
            responses=[
                {
                    "status": 200,
                    "body": {
                        "artifacts": [
                            {"databaseId": "16772187476", "name": "github-pages-1", "size": "2048"}
                        ]
                    },
                }
            ],
            env_overrides={
                "PAGES_ARTIFACT_NAME": "github-pages-1",
                "ACTIONS_RUNTIME_TOKEN": token,
            },
        )

        self.assertTrue(result["ok"], result)
        self.assertEqual(len(result["requests"]), 1)
        self.assertEqual(result["sleeps"], [])
        req = result["requests"][0]
        self.assertEqual(req["url"], EXPECTED_TWIRP_ENDPOINT)
        self.assertEqual(req["method"], "POST")
        self.assertEqual(req["headers"].get("Authorization"), f"Bearer {token}")
        self.assertEqual(req["headers"].get("Content-Type"), "application/json")
        self.assertTrue(req["hasSignal"])
        self.assertEqual(
            json.loads(req["body"]),
            {
                "workflow_run_backend_id": RUN_BACKEND_ID,
                "workflow_job_run_backend_id": JOB_BACKEND_ID,
            },
        )

    def test_wait_script_retries_from_empty_and_previous_attempt_until_visible(self):
        script = self._load_manifest_wait_script()

        result = run_wait_script(
            script,
            responses=[
                {"status": 200, "body": {}},
                {"status": 200, "body": {"artifacts": []}},
                {
                    "status": 200,
                    "body": {
                        "artifacts": [{"databaseId": "101", "name": "github-pages-1"}]
                    },
                },
                {
                    "status": 200,
                    "body": {
                        "artifacts": [
                            {"databaseId": "101", "name": "github-pages-1"},
                            {"databaseId": "202", "name": "github-pages-2"},
                        ]
                    },
                },
            ],
            env_overrides={"PAGES_ARTIFACT_NAME": "github-pages-2"},
        )

        self.assertTrue(result["ok"], result)
        self.assertEqual(len(result["requests"]), 4)
        self.assertEqual(result["sleeps"], [1000, 2000, 4000])

    def test_wait_script_fails_after_bounded_retries_when_artifact_never_appears(self):
        script = self._load_manifest_wait_script()

        result = run_wait_script(
            script,
            responses=[
                {
                    "status": 200,
                    "body": {
                        "artifacts": [{"databaseId": "101", "name": "github-pages-1"}]
                    },
                }
            ],
            env_overrides={"PAGES_ARTIFACT_NAME": "github-pages-2"},
        )

        self.assertFalse(result["ok"])
        self.assertIn("Timed out", result["error"])
        self.assertIn("github-pages-2", result["error"])
        self.assertEqual(len(result["requests"]), 8)
        self.assertEqual(result["sleeps"], [1000, 2000, 4000, 8000, 15000, 15000, 15000])

    def test_wait_script_fails_immediately_on_duplicate_matching_artifacts(self):
        script = self._load_manifest_wait_script()

        result = run_wait_script(
            script,
            responses=[
                {
                    "status": 200,
                    "body": {
                        "artifacts": [
                            {"databaseId": "201", "name": "github-pages-2"},
                            {"databaseId": "202", "name": "github-pages-2"},
                        ]
                    },
                }
            ],
            env_overrides={"PAGES_ARTIFACT_NAME": "github-pages-2"},
        )

        self.assertFalse(result["ok"])
        self.assertIn("Multiple artifacts", result["error"])
        self.assertEqual(len(result["requests"]), 1)
        self.assertEqual(result["sleeps"], [])

    def test_wait_script_fails_immediately_on_non_retryable_http_errors(self):
        script = self._load_manifest_wait_script()

        for status, msg in (
            (401, "unauthorized"),
            (403, "forbidden"),
            (404, "not found"),
        ):
            with self.subTest(status=status):
                result = run_wait_script(
                    script,
                    responses=[{"status": status, "body": {"code": "error", "msg": msg}}],
                )
                self.assertFalse(result["ok"])
                self.assertIn(f"HTTP {status}", result["error"])
                self.assertIn(msg, result["error"])
                self.assertNotIn("Timed out", result["error"])
                self.assertEqual(len(result["requests"]), 1)
                self.assertEqual(result["sleeps"], [])

    def test_wait_script_retries_transient_errors_and_recovers(self):
        script = self._load_manifest_wait_script()

        result = run_wait_script(
            script,
            responses=[
                {"status": 503, "body": "service unavailable"},
                {"status": 429, "headers": {"retry-after": "3"}, "body": "rate limited"},
                {"networkError": "socket hang up"},
                {
                    "status": 200,
                    "body": {"artifacts": [{"databaseId": "202", "name": "github-pages-2"}]},
                },
            ],
        )

        self.assertTrue(result["ok"], result)
        self.assertEqual(len(result["requests"]), 4)
        self.assertEqual(result["sleeps"], [1000, 3000, 4000])
        self.assertEqual(len(result["logs"]["warning"]), 3)

    def test_wait_script_preserves_last_diagnostic_when_transient_errors_exhaust_retries(self):
        script = self._load_manifest_wait_script()

        result = run_wait_script(
            script,
            responses=[{"status": 503, "body": "upstream backend unavailable"}],
        )

        self.assertFalse(result["ok"])
        self.assertIn("HTTP 503", result["error"])
        self.assertIn("upstream backend unavailable", result["error"])
        self.assertNotIn("Timed out", result["error"])
        self.assertEqual(len(result["requests"]), 8)
        self.assertEqual(result["sleeps"], [1000, 2000, 4000, 8000, 15000, 15000, 15000])

    def test_wait_script_fails_immediately_on_missing_or_invalid_runtime_token(self):
        script = self._load_manifest_wait_script()

        missing = run_wait_script(
            script,
            responses=[],
            env_overrides={"ACTIONS_RUNTIME_TOKEN": None},
        )
        self.assertFalse(missing["ok"])
        self.assertIn("ACTIONS_RUNTIME_TOKEN", missing["error"])
        self.assertEqual(missing["requests"], [])
        self.assertEqual(missing["sleeps"], [])

        bad_scope_token = make_runtime_jwt("Actions.OtherScope:only")
        bad_scope = run_wait_script(
            script,
            responses=[],
            env_overrides={"ACTIONS_RUNTIME_TOKEN": bad_scope_token},
        )
        self.assertFalse(bad_scope["ok"])
        self.assertIn("Actions.Results", bad_scope["error"])
        self.assertNotIn(bad_scope_token, bad_scope["error"])
        self.assertEqual(bad_scope["requests"], [])
        self.assertEqual(bad_scope["sleeps"], [])

    def test_deployment_has_a_single_page_workflow(self):
        self.assertFalse(PAGES_WORKFLOW.exists())

    def test_publish_skill_keeps_packages_on_main_and_generated_files_on_page(self):
        skill = PUBLISH_SKILL.read_text(encoding="utf-8")

        self.assertIn("Publish package files to the fixed source branch", skill)
        self.assertIn("main", skill)
        self.assertIn("invoked from `main`", skill)
        self.assertIn("checks out `page`", skill)
        self.assertIn("Never copy or merge files generated on `page` back into `main`", skill)
        for asset_path in PUBLISH_ASSETS:
            asset = asset_path.read_text(encoding="utf-8")
            self.assertIn("repository: wk1995/wk1995.github.io", asset)
            self.assertIn("ref: main", asset)
            self.assertNotIn("ref: page", asset)


if __name__ == "__main__":
    unittest.main()
