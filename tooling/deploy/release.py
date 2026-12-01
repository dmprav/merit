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
import urllib.parse
from pathlib import Path


NGINX = "nginx:1.30.8-alpine@sha256:8eb04fe3b385090e9aa02961f77398ad09b6bf33ab07f6669a5bb7acce22c0d3"
CONFIG = "/run/merit-config"
SLOTS = ("blue", "green")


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


def app_origin(env_text, environ=None):
    """Return the last APP_ORIGIN in a Docker env file.

    A bare APP_ORIGIN entry takes the deployment process value. Docker passes a
    host variable through an env file the same way, and the last entry wins.
    """
    environment = os.environ if environ is None else environ
    origin = None
    # Docker decodes an env file as UTF-8 with a BOM stripped. The mark is not whitespace.
    for raw in env_text.lstrip("\ufeff").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        key, separator, value = line.partition("=")
        if key.strip() != "APP_ORIGIN":
            continue
        if separator != "=":
            origin = environment.get("APP_ORIGIN", "")
            continue
        origin = value.strip()
        if len(origin) >= 2 and origin[0] == origin[-1] and origin[0] in "\"'":
            origin = origin[1:-1]
    if not origin:
        raise ValueError("APP_ORIGIN must be the public HTTPS origin.")
    return origin


def public_endpoint(origin):
    """Return the nginx server name and Host header for an APP_ORIGIN."""
    try:
        parts = urllib.parse.urlsplit(origin)
        port = parts.port
    except ValueError as error:
        raise ValueError("APP_ORIGIN must be the public HTTPS origin.") from error
    host = parts.hostname
    if (
        parts.scheme != "https"
        or host is None
        or parts.username is not None
        or parts.password is not None
        or parts.query
        or parts.fragment
        or parts.path not in ("", "/")
    ):
        raise ValueError("APP_ORIGIN must be the public HTTPS origin.")
    name = nginx_host(host)
    if port in (None, 443):
        return name, name
    return name, f"{name}:{port}"


def application_hostname(host):
    """Return the ASCII hostname the application derives from APP_ORIGIN.

    Python's IDNA codec maps ß to ss. The application's URL parser keeps it, so
    a non-ASCII name is resolved with that parser. An ASCII name stays here.
    """
    if host.isascii():
        return host.lower()
    completed = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            "process.stdout.write(new URL('https://' + process.argv[1]).hostname)",
            host,
        ],
        check=False,
        capture_output=True,
        text=True,
    )
    name = completed.stdout
    if completed.returncode != 0 or name == "" or not name.isascii():
        raise ValueError("APP_ORIGIN must be the public HTTPS origin.")
    return name


def nginx_host(host):
    """Return the nginx server name for a parsed hostname.

    The application normalizes a name to ASCII. An IPv6 literal keeps its brackets
    because that is the Host header form.
    """
    try:
        address = ipaddress.IPv6Address(host)
    except ValueError:
        address = None
    if address is not None:
        return f"[{address.compressed}]"
    name = application_hostname(host)
    # nginx stores the server name in a 512-byte hash bucket, which fits a DNS name.
    if len(name) > 253 or not re.fullmatch(
        r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*",
        name,
    ):
        raise ValueError("APP_ORIGIN must be the public HTTPS origin.")
    return name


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


def deploy(image, env_file):
    name = os.getenv("MERIT_DEPLOY_NAME", "merit")
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,48}", name):
        raise ValueError("MERIT_DEPLOY_NAME must be a short lowercase Docker name")
    network = os.getenv("MERIT_DEPLOY_NETWORK", "merit_default")
    services = os.getenv("MERIT_DEPLOY_SERVICES_NETWORK", network)
    proxy_ip = os.getenv("MERIT_DEPLOY_PROXY_IP", "")
    port = int(os.getenv("MERIT_DEPLOY_PORT", "8080"))
    timeout = int(os.getenv("MERIT_DEPLOY_READY_SECONDS", "90"))
    drain_seconds = int(os.getenv("MERIT_DEPLOY_DRAIN_SECONDS", "30"))
    trust_forwarded, forwarded_override = parse_forwarded_trust(
        os.getenv("MERIT_DEPLOY_TRUST_FORWARDED_IP", ""),
        os.getenv("MERIT_DEPLOY_FORWARDED_PEER", ""),
    )
    if not (1 <= port <= 65535 and timeout > 0 and drain_seconds > 0 and env_file.is_file()):
        raise ValueError("Check the loopback port, readiness and drain timeouts, and runtime env file")
    server_name, public_host = public_endpoint(app_origin(env_file.read_text()))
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
                docker("stop", "--time", "-1", container)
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
        pools = json.loads(docker("network", "inspect", "--format", "{{json .IPAM.Config}}", network))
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
        image_id = docker("image", "inspect", "--format", "{{.Id}}", image)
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
            docker("run", "-d", "--name", proxy, *labels, "--restart", "unless-stopped",
                   "--network", network, "--ip", proxy_ip, "-p", f"127.0.0.1:{port}:8080",
                   "-v", f"{config}:{CONFIG}:ro", "-v", f"{client}:/srv/merit:ro",
                   NGINX, "nginx", "-c", f"{CONFIG}/nginx.conf", "-g", "daemon off;")
        else:
            endpoint = info["NetworkSettings"]["Networks"].get(network, {})
            if (endpoint.get("IPAMConfig") or {}).get("IPv4Address") != proxy_ip:
                raise ValueError("Existing proxy uses a different network or static address")
            binding = info["HostConfig"]["PortBindings"].get("8080/tcp")
            if binding != [{"HostIp": "127.0.0.1", "HostPort": str(port)}]:
                raise ValueError("Existing proxy uses a different loopback port")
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
                networks = ["--network", services]
                if role == "web" and services != network:
                    networks.extend(["--network", network])
                docker("run", "-d", "--init", "--name", container, *labels,
                       "--restart", "unless-stopped", *networks,
                       "--env-file", str(env_file), "-e", "PORT=3000", *env, image_id, role)
            await_health((web, worker))
            docker("exec", proxy, "wget", "-qO", "/dev/null", "-T", "5", f"http://{web}:3000/_ready")
            retain_assets(web)
            write_config(staged, candidate)
            docker("exec", proxy, "nginx", "-t", "-c", f"{CONFIG}/next.conf")
        except (Exception, KeyboardInterrupt):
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", help="locally built or pulled release image")
    parser.add_argument("env_file", type=Path, help="Docker-format runtime environment")
    args = parser.parse_args()
    try:
        deploy(args.image, args.env_file)
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
