import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

// Docker presents every loopback published-port connection as the bridge gateway.
// The release template must restore the TLS proxy's client address from that peer
// and still ignore a forged forwarding header. With the switch off, the gateway
// stays the only address nginx will forward.
const run = promisify(execFile);
const root = resolve(import.meta.dirname, "../..");
const load = `
import importlib.util, json
spec = importlib.util.spec_from_file_location("release", "tooling/deploy/release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
`;

const python = (code: string) =>
  run("python3", ["-c", code], {
    cwd: root,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
  });

const evaluate = async (expression: string) => {
  const parsed: unknown = JSON.parse(
    (await python(`${load}\nprint(json.dumps(${expression}))`)).stdout,
  );
  return parsed;
};

const rejects = (expression: string, pattern: RegExp) =>
  assert.rejects(() => python(`${load}\n${expression}`), pattern);

const observedGateway = [
  { Subnet: "10.55.55.0/24", IPRange: "10.55.55.128/25", Gateway: "10.55.55.128" },
];
assert.equal(
  await evaluate(`str(release.network_gateway(${JSON.stringify(observedGateway)}, "10.55.55.2"))`),
  "10.55.55.128",
);
assert.equal(
  await evaluate(
    'str(release.network_gateway([{"Subnet": "10.81.0.0/24", "IPRange": "10.81.0.128/25"}], "10.81.0.2"))',
  ),
  "10.81.0.1",
);
assert.equal(
  await evaluate(
    `str(release.choose_forwarded_peer(True, None, ${JSON.stringify(observedGateway)}, "10.55.55.2"))`,
  ),
  "10.55.55.128",
);
assert.deepEqual(await evaluate('release.parse_forwarded_trust("", "")'), [false, null]);
assert.deepEqual(await evaluate('release.parse_forwarded_trust("1", "")'), [true, null]);
await rejects('release.parse_forwarded_trust("yes", "")', /MERIT_DEPLOY_TRUST_FORWARDED_IP/);
await rejects(
  'release.parse_forwarded_trust("", "10.55.55.128")',
  /MERIT_DEPLOY_FORWARDED_PEER requires/,
);
await rejects('release.parse_forwarded_trust("1", "0.0.0.0/0")', /one IPv4 address/);
await rejects('release.parse_forwarded_trust("1", "10.0.0.0/8")', /one IPv4 address/);
await rejects('release.parse_forwarded_trust("1", "127.0.0.1")', /loopback/);
assert.deepEqual(
  await evaluate(
    '(lambda parsed: [parsed[0], str(parsed[1])])(release.parse_forwarded_trust("1", "192.0.2.10"))',
  ),
  [true, "192.0.2.10"],
);
assert.equal(
  await evaluate(
    '(lambda parsed: str(parsed[1]))(release.parse_forwarded_trust("1", "169.254.1.1"))',
  ),
  "169.254.1.1",
);
assert.equal(
  await evaluate(
    `str(release.choose_forwarded_peer(True, release.ipaddress.IPv4Address("192.0.2.10"), ${JSON.stringify(observedGateway)}, "10.55.55.2"))`,
  ),
  "192.0.2.10",
);
await rejects(
  `release.choose_forwarded_peer(True, release.ipaddress.IPv4Address("10.55.55.2"), ${JSON.stringify(observedGateway)}, "10.55.55.2")`,
  /proxy container address/,
);

const runtimeEnv = [
  "# comment",
  "APP_ORIGIN=https://merit.example",
  "export DATABASE_URL=postgres://merit",
  'CLERK_SECRET_KEY="clerk secret"',
  "FILE_STORAGE_SECRET_ACCESS_KEY=storage",
  "OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer token",
  "RESEND_API_KEY=resend",
  "WORKER_DATABASE_URL=postgres://worker",
  "NOT_A_REAL_SETTING=1",
  "",
].join("\n");

const projected = async (role: string) =>
  (await evaluate(
    `release.project_env(${JSON.stringify(runtimeEnv)}, ${JSON.stringify(role)})`,
  )) as [string, string[]];

const webEnv = await projected("web");
assert.match(webEnv[0], /APP_ORIGIN=https:\/\/merit\.example/);
assert.match(webEnv[0], /^DATABASE_URL=postgres:\/\/merit$/m);
assert.doesNotMatch(webEnv[0], /^export /m);
assert.match(webEnv[0], /CLERK_SECRET_KEY="clerk secret"/);
assert.match(webEnv[0], /OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer token/);
assert.doesNotMatch(webEnv[0], /RESEND_API_KEY|WORKER_DATABASE_URL|NOT_A_REAL_SETTING/);
assert.deepEqual(webEnv[1], ["NOT_A_REAL_SETTING", "RESEND_API_KEY", "WORKER_DATABASE_URL"]);
const workerEnv = await projected("worker");
assert.match(workerEnv[0], /RESEND_API_KEY=resend/);
assert.match(workerEnv[0], /^WORKER_DATABASE_URL=postgres:\/\/worker$/m);
assert.match(workerEnv[0], /OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer token/);
assert.doesNotMatch(workerEnv[0], /CLERK_SECRET_KEY|FILE_STORAGE_SECRET_ACCESS_KEY/);
assert.doesNotMatch(workerEnv[0], /^DATABASE_URL=/m);
assert.deepEqual(workerEnv[1], [
  "CLERK_SECRET_KEY",
  "DATABASE_URL",
  "FILE_STORAGE_SECRET_ACCESS_KEY",
  "NOT_A_REAL_SETTING",
]);
await rejects('release.project_env("BROKEN\\n", "web")', /KEY=VALUE/);
await rejects('release.project_env("BAD NAME=1\\n", "worker")', /Invalid runtime env name/);
assert.equal(await evaluate('release.require_image("merit:local")'), "merit:local");
assert.equal(
  await evaluate(
    `release.require_image(${JSON.stringify(String(await evaluate("release.NGINX")))})`,
  ),
  await evaluate("release.NGINX"),
);
await rejects('release.require_image("--privileged")', /Image reference/);
await rejects('release.require_image("registry.example/../merit:local")', /Image reference/);
await rejects('release.require_network("-host", "MERIT_DEPLOY_NETWORK")', /Docker network name/);
assert.equal(await evaluate('release.size_bytes("1536m")'), 1536 * 1024 * 1024);
await rejects('release.require_tmp_headroom("64m", "128m")', /larger than their \/tmp tmpfs/);
await rejects(
  'release.os.environ.__setitem__("MERIT_DEPLOY_PIDS_LIMIT", "1"); release.read_count("MERIT_DEPLOY_PIDS_LIMIT", "256", 16, 4096)',
  /between 16 and 4096/,
);
assert.deepEqual(
  await evaluate(
    'release.proxy_problems({"Image": "sha256:old", "HostConfig": {"ReadonlyRootfs": False, "CapDrop": None, "SecurityOpt": None, "Memory": 0, "MemorySwap": 0, "PidsLimit": 0, "Tmpfs": None}, "Config": {"Entrypoint": None, "User": ""}}, "sha256:new", "256m", 256, "128m")',
  ),
  [
    "image",
    "read-only root",
    "capabilities",
    "new privileges",
    "memory limit",
    "process limit",
    "tmpfs",
    "entrypoint",
    "root user",
  ],
);

const hardenedProxy = (user: string, init: string) =>
  `{"Image": "sha256:new", "HostConfig": {"ReadonlyRootfs": True, "CapDrop": ["ALL"], "SecurityOpt": ["no-new-privileges:true"], "Memory": ${256 * 1024 * 1024}, "MemorySwap": ${256 * 1024 * 1024}, "PidsLimit": 256, "Tmpfs": {"/tmp": "rw,noexec,nosuid,nodev,size=128m"}, "Init": ${init}}, "Config": {"Entrypoint": ["nginx"], "User": ${JSON.stringify(user)}}}`;

assert.deepEqual(
  await evaluate(
    `release.proxy_problems(${hardenedProxy("0:0", "True")}, "sha256:new", "256m", 256, "128m")`,
  ),
  ["root user", "init"],
);
assert.deepEqual(
  await evaluate(
    `release.proxy_problems(${hardenedProxy("root:root", "False")}, "sha256:new", "256m", 256, "128m")`,
  ),
  ["root user"],
);
assert.deepEqual(
  await evaluate(
    `release.proxy_problems(${hardenedProxy("0:101", "False")}, "sha256:new", "256m", 256, "128m")`,
  ),
  ["root user"],
);

const rendered = async (peer: string | null, drainSeconds = 30) =>
  String(
    await evaluate(
      `release.render_nginx(open("tooling/deploy/nginx.conf").read(), "blue", "echo:8080", ${peer === null ? "None" : JSON.stringify(peer)}, "merit.example", "merit.example", ${drainSeconds})`,
    ),
  );

const trusted = await rendered("10.55.55.128");
const override = await rendered("192.0.2.10");
assert.match(override, /set_real_ip_from 192\.0\.2\.10;/);
assert.match(override, /192\.0\.2\.10 1;/);
assert.doesNotMatch(override, /10\.55\.55\.128/);
assert.match(trusted, /set_real_ip_from 10\.55\.55\.128;/);
assert.match(trusted, /real_ip_header X-Forwarded-For;/);
assert.match(trusted, /real_ip_recursive on;/);
assert.match(trusted, /proxy_set_header X-Forwarded-For \$remote_addr;/);
assert.equal(trusted.match(/proxy_pass/g)?.length, 2);
assert.match(trusted, /server_names_hash_bucket_size 512;/);
assert.match(trusted, /map_hash_bucket_size 512;/);
assert.match(trusted, /worker_shutdown_timeout 30s;/);
assert.match(trusted, /listen 8080 default_server;/);
assert.match(trusted, /return 421;/);
assert.match(trusted, /server_name merit\.example;/);
assert.match(trusted, /proxy_set_header Host merit\.example;/);
assert.doesNotMatch(
  trusted,
  /proxy_set_header Host \$http_host|@slot@|@proxy@|@forwarded_peer@|@real_ip@/,
);
const ignored = await rendered(null);
assert.doesNotMatch(
  ignored,
  /set_real_ip_from|real_ip_header|@slot@|@proxy@|@forwarded_peer@|@real_ip@/,
);
assert.match(ignored, /proxy_set_header X-Forwarded-For \$remote_addr;/);
const empty = String(
  await evaluate(
    'release.render_nginx(open("tooling/deploy/nginx.conf").read(), "empty", "echo:8080", "10.55.55.128", "merit.example", "merit.example")',
  ),
);
assert.match(empty, /return 503;/);
assert.doesNotMatch(empty, /proxy_pass/);
assert.match(empty, /set_real_ip_from 10\.55\.55\.128;/);
assert.match(trusted, /error_log stderr error;/);
assert.match(trusted, /pid \/tmp\/nginx\.pid;/);
assert.match(trusted, /client_body_temp_path \/tmp\/client_body;/);
assert.match(trusted, /access_log off;/);
assert.doesNotMatch(trusted, /error_log \/dev\/null/);
assert.match(
  String(
    await evaluate(
      'release.render_nginx(open("tooling/deploy/nginx.conf").read(), "blue", "echo:8080", None, "[2001:db8::1]", "[2001:db8::1]")',
    ),
  ),
  /\[2001:db8::1\]:443 1;/,
);
const longest = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
await rejects(
  'release.render_nginx("server_name @server_name@;", "blue", "echo:8080", None, "merit.example\\n", "merit.example")',
  /APP_ORIGIN/,
);

const docker = async (...args: string[]) => (await run("docker", args)).stdout.trim();

const harden = async (memory: string, pids: number, tmp: string) =>
  (await evaluate(
    `release.container_hardening(${JSON.stringify(memory)}, ${pids}, ${JSON.stringify(tmp)})`,
  )) as string[];

const image = String(await evaluate("release.NGINX"));

const nginxConfigTest = async (host: string) => {
  const config = String(
    await evaluate(
      `release.render_nginx(open("tooling/deploy/nginx.conf").read(), "blue", "127.0.0.1:9", None, ${JSON.stringify(host)}, ${JSON.stringify(host)})`,
    ),
  );
  const file = join(tmpdir(), `merit-nginx-${randomBytes(3).toString("hex")}.conf`);
  await writeFile(file, config);
  try {
    await run("docker", [
      "run",
      "--rm",
      "--entrypoint",
      "nginx",
      "-v",
      `${file}:/etc/nginx/nginx.conf:ro`,
      image,
      "-t",
    ]);
  } finally {
    await rm(file, { force: true });
  }
};

await nginxConfigTest("merit.example");
await nginxConfigTest("[2001:db8::1]");
await nginxConfigTest(longest);

const name = `merit-forward-${randomBytes(3).toString("hex")}`;
const directory = join(tmpdir(), name);

const octet = () => randomInt(20, 200);

const subnet = `10.${octet()}.${octet()}`;
const network = `${name}-net`;
const proxyIp = `${subnet}.2`;
const port = await new Promise<number>((resolvePort, reject) => {
  const socket = createServer();
  socket.once("error", reject);
  socket.listen(0, "127.0.0.1", () => {
    const address = socket.address();
    socket.close(() => resolvePort(typeof address === "object" && address ? address.port : 0));
  });
});

await mkdir(join(directory, "proxy"), { recursive: true });
await mkdir(join(directory, "echo"), { recursive: true });
await writeFile(join(directory, "projected.env"), webEnv[0], { mode: 0o600 });
assert.equal(
  await docker(
    "run",
    "--rm",
    "--env-file",
    join(directory, "projected.env"),
    "--entrypoint",
    "/bin/sh",
    image,
    "-c",
    'printf %s "$DATABASE_URL"',
  ),
  "postgres://merit",
);
await writeFile(
  join(directory, "echo/nginx.conf"),
  [
    "worker_processes 1;",
    "error_log stderr error;",
    "pid /tmp/nginx.pid;",
    "events {}",
    "http {",
    "  client_body_temp_path /tmp/client_body;",
    "  proxy_temp_path /tmp/proxy_temp;",
    "  fastcgi_temp_path /tmp/fastcgi_temp;",
    "  uwsgi_temp_path /tmp/uwsgi_temp;",
    "  scgi_temp_path /tmp/scgi_temp;",
    "  server {",
    "    listen 8080;",
    "    default_type text/plain;",
    "    location = /api/assistant/stream {",
    "      alias /srv/stream;",
    "      default_type text/event-stream;",
    "      limit_rate 64;",
    "    }",
    "    location / {",
    "      add_header X-Seen-Host $http_host always;",
    "      add_header X-Seen-Forwarded-Host $http_x_forwarded_host always;",
    '      return 200 "$http_x_forwarded_for\\n";',
    "    }",
    "  }",
    "}",
    "",
  ].join("\n"),
);

await writeFile(join(directory, "echo/stream"), "event: conversation\ndata: {}\n\n".repeat(1024));

const remove = async () => {
  await run("docker", ["rm", "-f", `${name}-proxy`, `${name}-echo`]).catch(() => undefined);
  await run("docker", ["network", "rm", network]).catch(() => undefined);
  await rm(directory, { recursive: true, force: true });
};

const publicHost = "merit.example";

const request = (forwardedFor?: string, host = publicHost, path = "/") =>
  new Promise<{
    status: number;
    body: string;
    seenHost?: string;
    seenForwardedHost?: string;
  }>((resolve, reject) => {
    const incoming = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        headers: {
          host,
          ...(forwardedFor ? { "x-forwarded-for": forwardedFor } : {}),
          "x-forwarded-host": "attacker.example",
        },
        signal: AbortSignal.timeout(5000),
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8").trim(),
            seenHost: response.headers["x-seen-host"]?.toString(),
            seenForwardedHost: response.headers["x-seen-forwarded-host"]?.toString(),
          }),
        );
      },
    );
    incoming.on("error", reject);
    incoming.end();
  });

try {
  await docker(
    "network",
    "create",
    "--subnet",
    `${subnet}.0/24`,
    "--ip-range",
    `${subnet}.128/25`,
    network,
  );
  const gateway = String(
    await evaluate(
      `str(release.network_gateway(json.loads(${JSON.stringify(await docker("network", "inspect", "--format", "{{json .IPAM.Config}}", network))}), ${JSON.stringify(proxyIp)}))`,
    ),
  );
  await writeFile(join(directory, "proxy/trusted.conf"), await rendered(gateway, 2));
  await writeFile(join(directory, "proxy/ignored.conf"), await rendered(null));
  const echoHardening = await harden("128m", 64, "32m");
  await docker(
    "run",
    "-d",
    "--name",
    `${name}-echo`,
    "--network",
    network,
    "--network-alias",
    "echo",
    ...echoHardening,
    "--entrypoint",
    "nginx",
    "-v",
    `${directory}/echo/nginx.conf:/etc/nginx/nginx.conf:ro`,
    "-v",
    `${directory}/echo/stream:/srv/stream:ro`,
    image,
    "-g",
    "daemon off;",
  );

  const startProxy = async (config: string) => {
    await run("docker", ["rm", "-f", `${name}-proxy`]).catch(() => undefined);
    const proxyHardening = await harden("128m", 64, "32m");
    await docker(
      "run",
      "-d",
      "--name",
      `${name}-proxy`,
      "--network",
      network,
      "--ip",
      proxyIp,
      "-p",
      `127.0.0.1:${port}:8080`,
      ...proxyHardening,
      "--entrypoint",
      "nginx",
      "-v",
      `${directory}/proxy/${config}:/run/merit-config/nginx.conf:ro`,
      image,
      "-c",
      "/run/merit-config/nginx.conf",
      "-g",
      "daemon off;",
    );
    // A missing header is rejected before the upstream exists, so readiness is a
    // forwarded client that reached the echo server.
    const deadline = Date.now() + 10_000;
    let lastError = "no response";
    while (Date.now() <= deadline) {
      try {
        const probe = await request("203.0.113.10");
        if (probe.status === 200) {
          return;
        }
        lastError = `${probe.status} ${probe.body}`;
      } catch (error) {
        lastError = String(error);
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 200));
    }
    throw new Error(`proxy was not ready: ${lastError}`);
  };

  await startProxy("trusted.conf");
  await writeFile(join(directory, "proxy-inspect.json"), await docker("inspect", `${name}-proxy`));
  assert.deepEqual(
    await evaluate(
      `release.proxy_problems(json.load(open(${JSON.stringify(join(directory, "proxy-inspect.json"))}))[0], release.resolve_image(release.NGINX), "128m", 64, "32m")`,
    ),
    [],
  );
  const first = await request("203.0.113.10");
  const second = await request("203.0.113.11");
  const spoofed = await request("198.51.100.9, 203.0.113.10");
  const appended = await request(`203.0.113.10, ${gateway}`);
  const missing = await request();
  const gatewayOnly = await request(gateway);
  const foreign = await request("203.0.113.10", "attacker.example");
  const explicitPort = await request("203.0.113.10", "merit.example:443");
  assert.equal(first.status, 200);
  assert.equal(first.body, "203.0.113.10");
  assert.equal(first.seenHost, publicHost);
  assert.equal(first.seenForwardedHost ?? "", "");
  assert.equal(second.body, "203.0.113.11");
  assert.equal(spoofed.body, "203.0.113.10");
  assert.equal(appended.body, "203.0.113.10");
  assert.equal(missing.status, 400);
  assert.equal(gatewayOnly.status, 400);
  assert.equal(foreign.status, 421);
  const absoluteForeign = await request(
    "203.0.113.10",
    "attacker.example",
    "http://merit.example/",
  );
  assert.equal(absoluteForeign.status, 421);
  assert.equal(explicitPort.status, 200);
  assert.equal(explicitPort.seenHost, publicHost);
  const asset = await request("203.0.113.10", publicHost, "/assets/missing.js");
  assert.equal(asset.status, 404);
  const hiddenAsset = await request(undefined, publicHost, "/assets/missing.js");
  assert.equal(hiddenAsset.status, 400);
  const assistant = await request("203.0.113.50", publicHost, "/api/assistant/watch");
  assert.equal(assistant.status, 200);
  assert.equal(assistant.body, "203.0.113.50");
  assert.equal(
    (
      await docker(
        "exec",
        `${name}-proxy`,
        "wget",
        "-qO-",
        "-T",
        "3",
        "--header",
        "Host: merit.example",
        "http://127.0.0.1:8080/",
      )
    ).trim(),
    "127.0.0.1",
  );

  // A watch already attached to the old generation cannot hold it through a release.
  // fetch() cannot set Host, and nginx accepts only the public name.
  const watch = () =>
    new Promise<Response>((resolve, reject) => {
      const signal = AbortSignal.timeout(10_000);
      const incoming = httpRequest(
        {
          host: "127.0.0.1",
          port,
          path: "/api/assistant/stream",
          headers: {
            host: publicHost,
            "x-forwarded-for": "203.0.113.50",
            "x-forwarded-host": "attacker.example",
          },
          signal,
        },
        (response) => {
          let settled = false;
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              const closed = () => {
                if (settled) {
                  return;
                }
                settled = true;
                controller.error(signal.aborted ? signal.reason : new Error("upstream closed"));
              };

              response.on("data", (chunk: Buffer) => {
                if (!settled) {
                  controller.enqueue(new Uint8Array(chunk));
                }
              });
              response.on("end", () => {
                if (settled) {
                  return;
                }
                settled = true;
                controller.close();
              });
              response.on("aborted", closed);
              response.on("error", closed);
              response.on("close", closed);
            },
            cancel() {
              response.destroy();
            },
          });
          resolve(
            new Response(body, {
              status: response.statusCode ?? 0,
              headers: {
                "content-type": String(response.headers["content-type"] ?? ""),
              },
            }),
          );
        },
      );
      incoming.on("error", reject);
      incoming.end();
    });

  const readSnapshot = async (response: Response) => {
    const reader = response.body?.getReader();
    assert(reader);
    let event = "";
    while (!event.includes("\n\n")) {
      const part = await reader.read();
      assert(!part.done, "Watch closed before its first snapshot");
      event += new TextDecoder().decode(part.value);
    }
    assert.match(event, /^event: conversation\ndata: \{\}/);
    return reader;
  };

  const oldWatch = await watch();
  assert.equal(oldWatch.headers.get("content-type"), "text/event-stream");
  const reader = await readSnapshot(oldWatch);
  await docker("kill", "--signal", "HUP", `${name}-proxy`);
  await assert.rejects(
    async () => {
      while (!(await reader.read()).done) {
        // Drain until nginx closes the old connection before the upstream finishes.
      }
    },
    (error: Error) => error.name !== "TimeoutError" && error.name !== "AbortError",
  );
  const reopened = await watch();
  assert.equal(reopened.status, 200);
  const latest = await readSnapshot(reopened);
  await latest.cancel();

  await startProxy("ignored.conf");
  const forged = await request("203.0.113.10");
  const other = await request("203.0.113.11");
  const plain = await request();
  assert.equal(forged.status, 200);
  assert.equal(forged.body, gateway);
  assert.deepEqual(other, forged);
  assert.deepEqual(plain, forged);
  assert.notEqual(forged.body, "203.0.113.10");

  const contextTag = `${name}-context`;
  await writeFile(
    join(directory, "context.Dockerfile"),
    `FROM ${image}\nCOPY app /check/app\nCOPY capabilities /check/capabilities\nCOPY foundation /check/foundation\nCOPY interfaces /check/interfaces\nCOPY tooling /check/tooling\n`,
  );
  await docker("build", "-f", join(directory, "context.Dockerfile"), "-t", contextTag, root);
  try {
    const listed = await docker(
      "run",
      "--rm",
      "--entrypoint",
      "/bin/sh",
      contextTag,
      "-c",
      [
        "test -f /check/app/scripts/serve.ts",
        "test -f /check/app/runtime/start",
        "find /check \\( -name seed.ts -o -name clean-demos.ts -o -name with-worker.ts -o -name '*.test.ts' -o -name '*.test.tsx' -o -name '*.spec.ts' -o -name '*.spec.tsx' -o -name '*.integration.ts' -o -name '*.integration.tsx' -o -path '*/tests/*' -o -path '*/fixtures/*' \\) -print",
      ].join(" && "),
    );
    assert.equal(listed, "");
  } finally {
    await run("docker", ["image", "rm", contextTag]).catch(() => undefined);
  }
} finally {
  await remove();
}
