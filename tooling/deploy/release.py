#!/usr/bin/env python3
"""Replace the web and worker on one Docker host behind a stable loopback listener."""

import argparse
import fcntl
import ipaddress
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path


# Stable nginxinc line. 1.30.8 has no unprivileged image; this digest is 1.30.6.
NGINX = (
    "nginxinc/nginx-unprivileged:1.30.6-alpine"
    "@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03"
)
CONFIG = "/run/merit-config"
SLOTS = ("blue", "green")
NETWORK_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,199}")
IMAGE_REF = re.compile(r"[a-z0-9][a-z0-9_.:@/-]{0,255}")
SIZE = re.compile(r"[1-9]\d{0,8}[kmgKMG]?")
ENV_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
# Each process receives only names it reads. A name absent from both stays out of both.
SHARED_ENV = frozenset({
    "APP_ORIGIN",
    "INVITATION_TOKEN_KEY",
    "MERIT_AI_CHAT_MODEL",
    "MERIT_AI_CHAT_PROVIDER",
    "MERIT_AI_MODEL",
    "MERIT_AI_REVIEW_MODEL",
    "MERIT_AI_REVIEW_PROVIDER",
    "MERIT_ANTHROPIC_API_KEY",
    "MERIT_ANTHROPIC_WORKSPACE_ID",
    "MERIT_POSTHOG_TRACING",
    "MERIT_RECONCILE_SCHEDULE_ID",
    "MERIT_TASK_QUEUE",
    "MERIT_TURN_TASK_QUEUE",
    "OPENAI_API_KEY",
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "OTEL_EXPORTER_OTLP_HEADERS",
    "OTEL_SERVICE_NAME",
    "OTEL_TRACE_FILTER",
    "TEMPORAL_ADDRESS",
    "TEMPORAL_ALLOW_INSECURE",
    "TEMPORAL_API_KEY",
    "TEMPORAL_NAMESPACE",
    "TEMPORAL_PAYLOAD_KEY",
    "TEMPORAL_TLS_CA",
    "TEMPORAL_TLS_CERT",
    "TEMPORAL_TLS_KEY",
    "VITE_POSTHOG_HOST",
    "VITE_POSTHOG_KEY",
})
WEB_ENV = SHARED_ENV | frozenset({
    "DATABASE_URL",
    "CLERK_ISSUER",
    "CLERK_PUBLISHABLE_KEY",
    "CLERK_SECRET_KEY",
    "FILE_STORAGE_ACCESS_KEY_ID",
    "FILE_STORAGE_BUCKET",
    "FILE_STORAGE_ENDPOINT",
    "FILE_STORAGE_REGION",
    "FILE_STORAGE_SECRET_ACCESS_KEY",
    "MERIT_CSP_REPORT_URI",
    "MERIT_OPERATOR_USER_IDS",
})
WORKER_ENV = SHARED_ENV | frozenset({
    "EMAIL_FROM",
    "MAILPIT_URL",
    "MERIT_DEV_PORT",
    "MERIT_LOCAL_WORKER",
    "MERIT_RECONCILE_INTERVAL_SECONDS",
    "RESEND_API_KEY",
    "WORKER_DATABASE_URL",
})
ROLE_ENV = {"web": WEB_ENV, "worker": WORKER_ENV}


def require_network(value, label):
    if not NETWORK_NAME.fullmatch(value):
        raise ValueError(f"{label} must be a Docker network name")
    return value


def require_image(value):
    if not IMAGE_REF.fullmatch(value) or ".." in value:
        raise ValueError("Image reference must be a name, tag, or digest")
    return value


def read_size(name, default):
    value = os.getenv(name, default)
    if not SIZE.fullmatch(value):
        raise ValueError(f"{name} must be a Docker size such as 512m")
    return value


def size_bytes(value):
    unit = value[-1].lower() if value[-1].isalpha() else ""
    number = int(value[:-1] if unit else value)
    return number * {"": 1, "k": 1024, "m": 1024 ** 2, "g": 1024 ** 3}[unit]


def read_count(name, default, low, high):
    raw = os.getenv(name, default)
    if not re.fullmatch(r"[1-9]\d{0,8}", raw):
        raise ValueError(f"{name} must be a positive integer")
    value = int(raw)
    if not low <= value <= high:
        raise ValueError(f"{name} must be between {low} and {high}")
    return value


def require_tmp_headroom(memory, tmp):
    if size_bytes(memory) <= size_bytes(tmp):
        raise ValueError("Container memory limits must be larger than their /tmp tmpfs")


def container_hardening(memory, pids, tmp_size):
    return [
        "--cap-drop=ALL",
        "--security-opt", "no-new-privileges:true",
        "--read-only",
        "--tmpfs", f"/tmp:rw,noexec,nosuid,nodev,size={tmp_size}",
        "--memory", memory,
        "--memory-swap", memory,
        "--pids-limit", str(pids),
    ]


def proxy_problems(info, nginx_id, memory, pids, tmp_size):
    """Return the ways a running proxy differs from the runtime this release starts."""
    host = info["HostConfig"]
    config = info["Config"]
    problems = []
    if info.get("Image") != nginx_id:
        problems.append("image")
    if host.get("ReadonlyRootfs") is not True:
        problems.append("read-only root")
    if host.get("CapDrop") != ["ALL"]:
        problems.append("capabilities")
    if "no-new-privileges:true" not in (host.get("SecurityOpt") or []):
        problems.append("new privileges")
    expected = size_bytes(memory)
    if host.get("Memory") != expected or host.get("MemorySwap") != expected:
        problems.append("memory limit")
    if host.get("PidsLimit") != pids:
        problems.append("process limit")
    if (host.get("Tmpfs") or {}).get("/tmp") != f"rw,noexec,nosuid,nodev,size={tmp_size}":
        problems.append("tmpfs")
    if config.get("Entrypoint") != ["nginx"]:
        problems.append("entrypoint")
    # "0:0" and "root:root" are still root. An empty user is the image default, which is root.
    if (config.get("User") or "0").split(":", 1)[0] in ("", "0", "root"):
        problems.append("root user")
    # --init makes docker-init PID 1, so a later HUP never reaches nginx.
    if host.get("Init"):
        problems.append("init")
    return problems


def project_env(text, role):
    """Keep one role's settings, preserving each accepted line for Docker to parse again."""
    allowed = ROLE_ENV[role]
    kept = []
    dropped = set()
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        body = stripped[7:].lstrip() if stripped.startswith("export ") else stripped
        if "=" not in body:
            raise ValueError("Runtime env lines must be KEY=VALUE")
        key = body.split("=", 1)[0].strip()
        if not ENV_NAME.fullmatch(key):
            raise ValueError(f"Invalid runtime env name: {key}")
        if key in allowed:
            # Docker's env-file parser rejects a leading "export".
            kept.append(body)
        else:
            dropped.add(key)
    body = "\n".join(kept)
    return (body + "\n") if body else "", sorted(dropped)


def resolve_image(ref, pull=False):
    args = ("image", "inspect", "--format", "{{.Id}}", "--", ref)
    try:
        return docker(*args)
    except subprocess.CalledProcessError:
        if not pull:
            raise
    subprocess.check_call(["docker", "pull", ref])
    return docker(*args)


def parse_forwarded_trust(trust, override):
    """Return whether to restore the client address, and an optional peer override."""
    if trust not in ("", "1"):
        raise ValueError("Set MERIT_DEPLOY_TRUST_FORWARDED_IP=1 or leave it unset")
    if trust != "1":
        if override:
            raise ValueError(
                "MERIT_DEPLOY_FORWARDED_PEER requires MERIT_DEPLOY_TRUST_FORWARDED_IP=1"
            )
        return False, None
    if not override:
        return True, None
    try:
        peer = ipaddress.IPv4Address(override)
    except ipaddress.AddressValueError as error:
        raise ValueError("MERIT_DEPLOY_FORWARDED_PEER must be one IPv4 address") from error
    if peer.is_loopback:
        raise ValueError("MERIT_DEPLOY_FORWARDED_PEER must not be a loopback address")
    return True, peer


def network_gateway(pools, proxy_ip):
    """Return the bridge address Docker uses as the source of published-port connections."""
    proxy = ipaddress.IPv4Address(proxy_ip)
    for pool in pools:
        subnet = pool.get("Subnet")
        if not subnet:
            continue
        network = ipaddress.ip_network(subnet)
        if not isinstance(network, ipaddress.IPv4Network) or proxy not in network:
            continue
        gateway = pool.get("Gateway")
        if gateway:
            peer = ipaddress.IPv4Address(gateway)
            if peer not in network:
                raise ValueError("Release network gateway is outside its subnet")
            return peer
        try:
            return next(network.hosts())
        except StopIteration as error:
            raise ValueError("Release network has no IPv4 gateway for the proxy address") from error
    raise ValueError("Release network has no IPv4 gateway for the proxy address")


def choose_forwarded_peer(enabled, override, pools, proxy_ip):
    if not enabled:
        return None
    peer = override if override is not None else network_gateway(pools, proxy_ip)
    if peer == ipaddress.IPv4Address(proxy_ip):
        raise ValueError("The trusted forwarding peer must not be the proxy container address")
    return peer


class DrainTimeout(RuntimeError):
    """Traffic switched successfully but the previous workers have not exited."""


def public_endpoint(image, env_file):
    """Read the public authority with the candidate image and its actual Docker env."""
    probe = """
        import { readAppOrigin } from './src/server/runtime-config.server.ts';
        const url = new URL(readAppOrigin(process.env, { local: false }));
        if (url.protocol !== 'https:') throw new Error('APP_ORIGIN must use HTTPS.');
        console.log(JSON.stringify([url.hostname, url.host]));
    """
    hostname, host = json.loads(docker(
        "run", "--rm", "--network", "none", "--env-file", str(env_file),
        "--entrypoint", "node", image, "--import", "tsx", "--input-type=module", "-e", probe,
    ))
    # nginx removes the DNS root dot when selecting a virtual server; the HTTP
    # authority forwarded to the application must retain it.
    name = hostname.removesuffix(".")
    if not name.startswith("["):
        label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
        if len(name) > 253 or not re.fullmatch(rf"{label}(?:\.{label})*", name):
            raise ValueError("APP_ORIGIN must be the public HTTPS origin.")
    return name, host


def nginx_token(value, port_allowed):
    name = r"(?:[a-z0-9.-]+|\[[0-9a-f:]+\])"
    pattern = rf"{name}(?::[0-9]{{1,5}})?" if port_allowed else name
    if not re.fullmatch(pattern, value):
        raise ValueError("APP_ORIGIN must be the public HTTPS origin.")
    return value


def accepted_hosts(public_host):
    """Match the public host, and its explicit HTTPS port when that port is the default."""
    if public_host.startswith("["):
        explicit_port = not public_host.endswith("]")
    else:
        explicit_port = ":" in public_host
    names = [public_host] if explicit_port else [public_host, f"{public_host}:443"]
    entries = "\n".join(f"        {name} 1;" for name in names)
    return "map $http_host $merit_public_host {\n        default 0;\n" f"{entries}\n" "    }"


def render_nginx(template, slot, upstream, peer, server_name, public_host, drain_seconds=30):
    if slot not in (*SLOTS, "empty"):
        raise ValueError("Unrecognized nginx slot")
    server_name = nginx_token(server_name, port_allowed=False)
    public_host = nginx_token(public_host, port_allowed=True)
    proxy = "return 503;" if slot == "empty" else (
        f"set $backend {upstream};\n            proxy_pass http://$backend;"
    )
    if peer is None:
        forwarded = ""
        real_ip = ""
    else:
        address = ipaddress.IPv4Address(peer)
        forwarded = (
            "geo $merit_forwarded_peer {\n"
            "        default 0;\n"
            f"        {address} 1;\n"
            "    }"
        )
        real_ip = (
            f"set_real_ip_from {address};\n"
            "        real_ip_header X-Forwarded-For;\n"
            "        real_ip_recursive on;\n"
            "        if ($merit_forwarded_peer) { return 400; }"
        )
    rendered = (
        template.replace("@slot@", slot)
        .replace("@proxy@", proxy)
        .replace("@drain_seconds@", str(drain_seconds))
        .replace("@forwarded_peer@", forwarded)
        .replace("@real_ip@", real_ip)
        .replace("@server_name@", server_name)
        .replace("@public_host@", public_host)
        .replace("@accepted_hosts@", accepted_hosts(public_host))
    )
    if any(
        token in rendered
        for token in (
            "@slot@",
            "@proxy@",
            "@forwarded_peer@",
            "@real_ip@",
            "@server_name@",
            "@public_host@",
            "@accepted_hosts@",
            "@drain_seconds@",
        )
    ):
        raise RuntimeError("nginx template placeholder was not filled")
    return rendered


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True).strip()


def validate_env_file(path, forbidden_key):
    # Docker accepts both NAME=value and a bare NAME imported from the invoking environment.
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        stripped = line.strip()
        if stripped.startswith("export "):
            stripped = stripped[7:].lstrip()
        if stripped.partition("=")[0] == forbidden_key:
            raise ValueError(f"{path} must not contain {forbidden_key}")


def deploy(image, web_env_file, worker_env_file):
    validate_env_file(web_env_file, "WORKER_DATABASE_URL")
    validate_env_file(worker_env_file, "DATABASE_URL")
    name = os.getenv("MERIT_DEPLOY_NAME", "merit")
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,48}", name):
        raise ValueError("MERIT_DEPLOY_NAME must be a short lowercase Docker name")
    image = require_image(image)
    network = require_network(os.getenv("MERIT_DEPLOY_NETWORK", "merit_default"), "MERIT_DEPLOY_NETWORK")
    services = require_network(
        os.getenv("MERIT_DEPLOY_SERVICES_NETWORK", network), "MERIT_DEPLOY_SERVICES_NETWORK"
    )
    web_memory = read_size("MERIT_DEPLOY_WEB_MEMORY", "1536m")
    worker_memory = read_size("MERIT_DEPLOY_WORKER_MEMORY", "1g")
    proxy_memory = read_size("MERIT_DEPLOY_PROXY_MEMORY", "256m")
    tmp_size = read_size("MERIT_DEPLOY_TMP_SIZE", "64m")
    proxy_tmp = read_size("MERIT_DEPLOY_PROXY_TMP_SIZE", "128m")
    pids = read_count("MERIT_DEPLOY_PIDS_LIMIT", "256", 16, 4096)
    for memory, tmp in ((web_memory, tmp_size), (worker_memory, tmp_size), (proxy_memory, proxy_tmp)):
        require_tmp_headroom(memory, tmp)
    proxy_ip = os.getenv("MERIT_DEPLOY_PROXY_IP", "")
    port = int(os.getenv("MERIT_DEPLOY_PORT", "8080"))
    timeout = int(os.getenv("MERIT_DEPLOY_READY_SECONDS", "90"))
    drain_seconds = int(os.getenv("MERIT_DEPLOY_DRAIN_SECONDS", "30"))
    trust_forwarded, forwarded_override = parse_forwarded_trust(
        os.getenv("MERIT_DEPLOY_TRUST_FORWARDED_IP", ""),
        os.getenv("MERIT_DEPLOY_FORWARDED_PEER", ""),
    )
    web_env_file = web_env_file.resolve()
    worker_env_file = worker_env_file.resolve()
    if not (
        1 <= port <= 65535
        and timeout > 0
        and drain_seconds > 0
        and web_env_file.is_file()
        and worker_env_file.is_file()
    ):
        raise ValueError("Check the loopback port, readiness and drain timeouts, and runtime env files")
    projected = {}
    for role, source in (("web", web_env_file), ("worker", worker_env_file)):
        body, dropped = project_env(source.read_text(encoding="utf-8-sig"), role)
        if dropped:
            print(f"Leaving {role} without: {', '.join(dropped)}", file=sys.stderr, flush=True)
        projected[role] = body
    state = Path(os.getenv("MERIT_DEPLOY_STATE", Path.home() / ".local/state" / name)).resolve()
    os.umask(0o022)
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    config = state / "config"
    client = state / "client"
    proxy = f"{name}-proxy"
    template = Path(__file__).with_name("nginx.conf").read_text()
    labels = ["--label", f"merit.deploy={name}", "--label", f"merit.deploy.state={state}"]

    def inspect(container):
        if not docker("ps", "-aq", "--filter", f"name=^/{container}$"):
            return None
        info = json.loads(docker("inspect", container))[0]
        owner = info["Config"]["Labels"]
        if owner.get("merit.deploy") != name or owner.get("merit.deploy.state") != str(state):
            raise RuntimeError(f"Container name belongs to another deployment: {container}")
        return info

    def stop_slot(slot):
        for role in ("worker", "web"):
            container = f"{name}-{slot}-{role}"
            if inspect(container):
                # Leave ten seconds beyond the worker force deadline for its DB and telemetry drain.
                docker("stop", "--time", "200", container)
                docker("rm", container)

    def write_config(path, slot):
        path.write_text(
            render_nginx(
                template,
                slot,
                f"{name}-{slot}-web:3000",
                peer,
                server_name,
                public_host,
                drain_seconds,
            )
        )

    def live_slot():
        deadline = time.monotonic() + timeout
        while True:
            try:
                return docker("exec", proxy, "wget", "-qO-", "-T", "2", "http://127.0.0.1:8081/")
            except subprocess.CalledProcessError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.25)

    def verify_serving(slot):
        if slot == "empty":
            return
        docker(
            "exec",
            proxy,
            "wget",
            "-qO",
            "/dev/null",
            "-T",
            "3",
            "--header",
            f"Host: {public_host}",
            "http://127.0.0.1:8080/_ready",
        )
        for role in ("web", "worker"):
            container = f"{name}-{slot}-{role}"
            status = inspect(container)["State"]
            if status["Status"] != "running" or status["Health"]["Status"] != "healthy":
                raise RuntimeError(f"{container} lost readiness after the switch")

    def reload_and_drain(slot):
        # nginx is PID 1. With no cache manager, its children are the workers serving
        # the old configuration. They exit only after finishing their requests.
        children = ("exec", proxy, "cat", "/proc/1/task/1/children")
        previous = set(docker(*children).split())
        docker("kill", "--signal", "HUP", proxy)
        deadline = time.monotonic() + timeout
        while live_slot() != slot:
            if time.monotonic() > deadline:
                raise RuntimeError(f"nginx did not activate {slot}; both releases retained")
            time.sleep(0.25)
        print(f"Traffic switched to {slot}; draining previous requests", flush=True)
        verify_serving(slot)
        # A stuck worker or a generation with an older shutdown policy must not block the driver.
        drain_deadline = time.monotonic() + drain_seconds + 15
        next_check = time.monotonic() + 3
        while previous.intersection(docker(*children).split()):
            if time.monotonic() >= drain_deadline:
                verify_serving(slot)
                raise DrainTimeout(f"{slot} is serving; nginx drain expired, both releases retained")
            time.sleep(0.25)
            if time.monotonic() >= next_check:
                verify_serving(slot)
                next_check = time.monotonic() + 3
        verify_serving(slot)

    def await_health(containers):
        deadline = time.monotonic() + timeout
        while True:
            statuses = {}
            for container in containers:
                status = inspect(container)["State"]
                health = status.get("Health", {}).get("Status", "no health check")
                statuses[container] = health if status["Status"] == "running" else status["Status"]
            if all(value == "healthy" for value in statuses.values()):
                return
            if time.monotonic() > deadline or any(
                value not in ("healthy", "starting") for value in statuses.values()
            ):
                raise RuntimeError(f"Candidate readiness failed: {statuses}")
            time.sleep(0.5)

    def retain_assets(web):
        # Publish each completed content-hashed file atomically. An open browser
        # can still lazy-load its build's assets after its release is retired.
        with tempfile.TemporaryDirectory(dir=state) as staging:
            docker("cp", f"{web}:/opt/merit/app/dist/client/assets/.", staging)
            for source in Path(staging).rglob("*"):
                if source.is_file():
                    target = client / "assets" / source.relative_to(staging)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    if not target.exists():
                        source.chmod(0o644)
                        os.link(source, target)

    with (state / "lock").open("a+") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RuntimeError("Another deployment is using this state directory") from error
        lock.seek(0)
        owner = lock.read().strip()
        if owner and owner != name:
            raise RuntimeError(f"State directory already belongs to {owner}")
        if not owner:
            lock.write(name)
            lock.flush()
        pools = json.loads(docker("network", "inspect", "--format", "{{json .IPAM.Config}}", "--", network))
        if not proxy_ip:
            raise ValueError("Set MERIT_DEPLOY_PROXY_IP to a reserved IPv4 address on the release network")
        address = ipaddress.IPv4Address(proxy_ip)
        if not any(pool.get("IPRange") and address in ipaddress.ip_network(pool["Subnet"])
                   and address not in ipaddress.ip_network(pool["IPRange"]) for pool in pools):
            raise ValueError("Reserve the proxy IP inside the release subnet and outside its --ip-range")
        # Published-port connections arrive from the bridge gateway. Trust that
        # peer's forwarding header only when the operator says a TLS proxy is
        # the sole client and it records the browser address there.
        peer = choose_forwarded_peer(trust_forwarded, forwarded_override, pools, proxy_ip)
        # Resolve the tag once so both processes use identical bytes.
        image_id = resolve_image(image)
        nginx_id = resolve_image(NGINX, pull=True)
        role_env = {}

        def discard_role_env():
            for path in role_env.values():
                path.unlink(missing_ok=True)

        def write_private(path, text):
            # A created file is 0600, and an existing one is tightened. A symlink is refused.
            descriptor = os.open(
                path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600
            )
            try:
                os.fchmod(descriptor, 0o600)
                os.write(descriptor, text.encode())
            finally:
                os.close(descriptor)

        try:
            for role in ("web", "worker"):
                path = state / f"{role}.env"
                role_env[role] = path
                write_private(path, projected[role])
            # The origin probe uses the projected web file, so a leading export is already gone.
            server_name, public_host = public_endpoint(image_id, role_env["web"])
            config.mkdir(exist_ok=True)
            client.mkdir(exist_ok=True)
            active_config = config / "nginx.conf"
            confirmed = config / "confirmed.conf"
            staged = config / "next.conf"
            if not confirmed.exists():
                write_config(staged, "empty")
                staged.replace(confirmed)

            def restore_confirmed():
                staged.write_bytes(confirmed.read_bytes())
                staged.replace(active_config)

            def confirm_active():
                staged.write_bytes(active_config.read_bytes())
                staged.replace(confirmed)

            # A crash during the switch can leave a live but unverified generation.
            # Keep the previous pair until both the public route and new worker pass.
            interrupted = not active_config.is_file() or active_config.read_bytes() != confirmed.read_bytes()
            if interrupted:
                restore_confirmed()
            active = confirmed.read_text().splitlines()[0].removeprefix("# slot ")
            if active not in (*SLOTS, "empty"):
                raise RuntimeError("Unrecognized active nginx configuration")
            candidate = "green" if active == "blue" else "blue"
            info = inspect(proxy)
            if not info:
                # A saved config from the previous proxy has no writable pid or temp paths.
                # Stage the replacement, then confirm it, before this process becomes the listener.
                write_config(staged, active)
                staged.replace(active_config)
                confirm_active()
                docker("run", "-d", "--name", proxy, *labels, "--restart", "unless-stopped",
                       "--network", network, "--ip", proxy_ip, "-p", f"127.0.0.1:{port}:8080",
                       "-v", f"{config}:{CONFIG}:ro", "-v", f"{client}:/srv/merit:ro",
                       *container_hardening(proxy_memory, pids, proxy_tmp),
                       "--entrypoint", "nginx",
                       NGINX, "-c", f"{CONFIG}/nginx.conf", "-g", "daemon off;")
            else:
                endpoint = info["NetworkSettings"]["Networks"].get(network, {})
                if (endpoint.get("IPAMConfig") or {}).get("IPv4Address") != proxy_ip:
                    raise ValueError("Existing proxy uses a different network or static address")
                binding = info["HostConfig"]["PortBindings"].get("8080/tcp")
                if binding != [{"HostIp": "127.0.0.1", "HostPort": str(port)}]:
                    raise ValueError("Existing proxy uses a different loopback port")
                problems = proxy_problems(info, nginx_id, proxy_memory, pids, proxy_tmp)
                if problems:
                    raise ValueError(
                        "Existing proxy does not match this release ("
                        + ", ".join(problems)
                        + "). Remove it and rerun"
                    )
                if not info["State"]["Running"]:
                    docker("start", proxy)
            web, worker = (f"{name}-{candidate}-{role}" for role in ("web", "worker"))
            if live_slot() != active or inspect(web) or inspect(worker):
                # Reconcile a previous interrupted invocation before reusing a slot
                # that a surviving nginx worker could still be serving.
                reload_and_drain(active)
                stop_slot(candidate)
            try:
                for role, container in (("web", web), ("worker", worker)):
                    env = ["-e", f"TRUSTED_PROXY_IP={proxy_ip}"] if role == "web" else []
                    memory = web_memory if role == "web" else worker_memory
                    networks = ["--network", services]
                    if role == "web" and services != network:
                        networks.extend(["--network", network])
                    docker("run", "-d", "--init", "--name", container, *labels,
                           "--restart", "unless-stopped", *networks,
                           *container_hardening(memory, pids, tmp_size),
                           "--env-file", str(role_env[role]),
                           "-e", "PORT=3000", *env, image_id, role)
                # Docker copied the settings into the container config at create time.
                discard_role_env()
                await_health((web, worker))
                docker("exec", proxy, "wget", "-qO", "/dev/null", "-T", "5", f"http://{web}:3000/_ready")
                retain_assets(web)
                write_config(staged, candidate)
                docker("exec", proxy, "nginx", "-t", "-c", f"{CONFIG}/next.conf")
            except (Exception, KeyboardInterrupt):
                discard_role_env()
                stop_slot(candidate)
                raise
            staged.replace(active_config)
            try:
                reload_and_drain(candidate)
            except DrainTimeout:
                # The route passed verification. Keep it serving on retry while the
                # old workers and their backend finish draining.
                confirm_active()
                raise
            except (Exception, KeyboardInterrupt):
                print(f"Cutover failed; restoring {active}", file=sys.stderr, flush=True)
                restore_confirmed()
                reload_and_drain(active)
                stop_slot(candidate)
                raise
            confirm_active()
            if active in SLOTS:
                stop_slot(active)
            print(f"{candidate} is serving on 127.0.0.1:{port}", flush=True)
        finally:
            discard_role_env()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", help="locally built or pulled release image")
    parser.add_argument("web_env_file", type=Path, help="Docker-format web environment")
    parser.add_argument("worker_env_file", type=Path, help="Docker-format worker environment")
    args = parser.parse_args()
    try:
        deploy(args.image, args.web_env_file, args.worker_env_file)
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
