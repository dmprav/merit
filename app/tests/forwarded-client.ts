import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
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

const rendered = async (peer: string | null) =>
  String(
    await evaluate(
      `release.render_nginx(open("tooling/deploy/nginx.conf").read(), "blue", "echo:8080", ${peer === null ? "None" : JSON.stringify(peer)})`,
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
assert.doesNotMatch(trusted, /@slot@|@proxy@|@forwarded_peer@|@real_ip@/);
const ignored = await rendered(null);
assert.doesNotMatch(
  ignored,
  /set_real_ip_from|real_ip_header|@slot@|@proxy@|@forwarded_peer@|@real_ip@/,
);
assert.match(ignored, /proxy_set_header X-Forwarded-For \$remote_addr;/);
const empty = String(
  await evaluate(
    'release.render_nginx(open("tooling/deploy/nginx.conf").read(), "empty", "echo:8080", "10.55.55.128")',
  ),
);
assert.match(empty, /return 503;/);
assert.doesNotMatch(empty, /proxy_pass/);
assert.match(empty, /set_real_ip_from 10\.55\.55\.128;/);

const docker = async (...args: string[]) => (await run("docker", args)).stdout.trim();

const image = String(await evaluate("release.NGINX"));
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
await writeFile(
  join(directory, "echo/nginx.conf"),
  'worker_processes 1;\nevents {}\nhttp {\n  server {\n    listen 8080;\n    default_type text/plain;\n    location / { return 200 "$http_x_forwarded_for\\n"; }\n  }\n}\n',
);

const remove = async () => {
  await run("docker", ["rm", "-f", `${name}-proxy`, `${name}-echo`]).catch(() => undefined);
  await run("docker", ["network", "rm", network]).catch(() => undefined);
  await rm(directory, { recursive: true, force: true });
};

const request = async (forwardedFor?: string) => {
  const response = await fetch(`http://127.0.0.1:${port}/`, {
    headers: forwardedFor ? { "x-forwarded-for": forwardedFor } : {},
    signal: AbortSignal.timeout(5000),
  });
  return { status: response.status, body: (await response.text()).trim() };
};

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
  await writeFile(join(directory, "proxy/trusted.conf"), await rendered(gateway));
  await writeFile(join(directory, "proxy/ignored.conf"), await rendered(null));
  await docker(
    "run",
    "-d",
    "--name",
    `${name}-echo`,
    "--network",
    network,
    "--network-alias",
    "echo",
    "-v",
    `${directory}/echo/nginx.conf:/etc/nginx/nginx.conf:ro`,
    image,
  );

  const startProxy = async (config: string) => {
    await run("docker", ["rm", "-f", `${name}-proxy`]).catch(() => undefined);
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
      "-v",
      `${directory}/proxy/${config}:/etc/nginx/nginx.conf:ro`,
      image,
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
  const first = await request("203.0.113.10");
  const second = await request("203.0.113.11");
  const spoofed = await request("198.51.100.9, 203.0.113.10");
  const appended = await request(`203.0.113.10, ${gateway}`);
  const missing = await request();
  const gatewayOnly = await request(gateway);
  assert.deepEqual(first, { status: 200, body: "203.0.113.10" });
  assert.deepEqual(second, { status: 200, body: "203.0.113.11" });
  assert.deepEqual(spoofed, { status: 200, body: "203.0.113.10" });
  assert.deepEqual(appended, { status: 200, body: "203.0.113.10" });
  assert.equal(missing.status, 400);
  assert.equal(gatewayOnly.status, 400);
  const asset = await fetch(`http://127.0.0.1:${port}/assets/missing.js`, {
    headers: { "x-forwarded-for": "203.0.113.10" },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(asset.status, 404);
  const hiddenAsset = await fetch(`http://127.0.0.1:${port}/assets/missing.js`, {
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(hiddenAsset.status, 400);
  const assistant = await fetch(`http://127.0.0.1:${port}/api/assistant/watch`, {
    headers: { "x-forwarded-for": "203.0.113.50" },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(assistant.status, 200);
  assert.equal((await assistant.text()).trim(), "203.0.113.50");
  assert.equal(
    (
      await docker("exec", `${name}-proxy`, "wget", "-qO-", "-T", "3", "http://127.0.0.1:8080/")
    ).trim(),
    "127.0.0.1",
  );

  await startProxy("ignored.conf");
  const forged = await request("203.0.113.10");
  const other = await request("203.0.113.11");
  const plain = await request();
  assert.equal(forged.status, 200);
  assert.equal(forged.body, gateway);
  assert.deepEqual(other, forged);
  assert.deepEqual(plain, forged);
  assert.notEqual(forged.body, "203.0.113.10");
} finally {
  await remove();
}
