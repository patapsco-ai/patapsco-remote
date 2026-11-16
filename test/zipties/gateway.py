"""A real zip-ties gateway for the extension's live test: echo agent, fake LLM upstream, temp data dir.

Run with a zip-ties checkout's interpreter: `<zip-ties>/.venv/bin/python test/zipties/gateway.py --port N --data DIR`.
Prints one line `READY {"url": ..., "deployment": ...}` once an echo agent is deployed, then serves until killed.
Platform-minted identities (HS256, iss patapsco-ai-platform, aud zip-ties) are trusted with ZT_PLATFORM_SECRET.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys

import httpx
import uvicorn

from zip_ties_core.config.schema import ZipTiesConfig
from zip_ties_gateway.asgi_stream import StreamingASGITransport
from zip_ties_gateway.auth import JwtAuthenticator
from zip_ties_core.interfaces.auth import Authenticator
from zip_ties_gateway.testing import FakeUpstream
from zip_ties_server import Bootstrap, create_app


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, required=True)
    ap.add_argument("--data", required=True)
    args = ap.parse_args()
    os.environ.setdefault("ZT_TEST_FIXTURES", "1")

    upstream = FakeUpstream(models=["qwen3.6-27b"], require_key="upstream-secret")
    up_transport = StreamingASGITransport(upstream.app)
    orig_init = httpx.AsyncClient.__init__

    def patched(self, *a, **kw):
        if str(kw.get("base_url", "")).startswith("http://fake-upstream"):
            kw["transport"] = up_transport
        orig_init(self, *a, **kw)

    httpx.AsyncClient.__init__ = patched  # type: ignore[method-assign]

    cfg = ZipTiesConfig(
        data_dir=args.data,
        server={"host": "127.0.0.1", "port": args.port, "api_keys": {"admin-key": ["system_admin"], "exec-key": ["executor"]}},
        node_id="node-1",
        inspection={"probe_on_ready": False},
        kv={"default": {"kind": "sqlite", "path": "{data_dir}/state.db"}},
        repositories={"default": {"kind": "sqlite", "path": "{data_dir}/state.db"}},
        events={"default": {"kind": "memory"}},
        credential_issuers={"default": {"kind": "repository"}},
        policy_engines={"default": {"kind": "matrix"}},
        usage_ledgers={"default": {"kind": "repository"}},
        llm_providers={"default": {"kind": "openai_compatible", "base_url": "http://fake-upstream/v1", "api_key": "upstream-secret"}},
        catalogs={"default": {"kind": "file"}},
        deploy_backends={"default": {"kind": "fake", "root": os.path.join(args.data, "pods")}},
    )
    container = Bootstrap(cfg).build()
    if os.environ.get("ZT_PLATFORM_SECRET"):
        container.add(Authenticator, "platform", JwtAuthenticator("platform", JwtAuthenticator.Options(
            issuer="patapsco-ai-platform", audience="zip-ties", shared_secret={"env": "ZT_PLATFORM_SECRET"},
            role_mappings=[{"role": "system_admin", "when": {"claim": "groups", "contains": "admin"}},
                           {"role": "executor", "when": {"claim": "groups", "contains": "user"}}])))
    app = create_app(container, api_keys=cfg.server.api_keys)
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=args.port, log_level="warning", lifespan="on",
                                           timeout_graceful_shutdown=3))
    task = asyncio.create_task(server.serve())
    while not server.started:
        if task.done():
            task.result()
        await asyncio.sleep(0.05)
    url = f"http://127.0.0.1:{args.port}"
    async with httpx.AsyncClient(base_url=url, timeout=120) as h:
        r = await h.post("/api/v1/deployments", headers={"Authorization": "Bearer admin-key"},
                         json={"entry": "echo", "name": "echo", "wait": True, "wait_timeout_s": 90})
        r.raise_for_status()
        dep = r.json()
    print("READY " + json.dumps({"url": url, "deployment": dep["id"]}), flush=True)
    await task


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        sys.exit(0)
