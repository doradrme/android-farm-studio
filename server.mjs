import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const IS_SEA = Boolean(process.env.AF_SEA_MODE);
const BASE_DIR = IS_SEA ? path.dirname(process.execPath) : __dirname;

const PORT = Number(process.env.BULK_PANEL_PORT || 7200);
const PROXY_PORT = Number(process.env.BULK_PROXY_PORT || 8888);
const SOCKS_PORT = Number(process.env.BULK_SOCKS_PORT || 8889);
const ADB_HOST = process.env.ADB_HOST || '127.0.0.1';
const ADB_PORT = Number(process.env.ADB_PORT || 5037);

const PUBLIC_DIR = path.join(BASE_DIR, 'public');
const VENDOR_DIR = path.join(BASE_DIR, 'vendor');
const FONTS_DIR = fs.existsSync(path.join(BASE_DIR, 'font'))
  ? path.join(BASE_DIR, 'font')
  : path.resolve(BASE_DIR, '..', 'font');
const STF_SERVICE_APK = fs.existsSync(path.join(VENDOR_DIR, 'STFService.apk'))
  ? path.join(VENDOR_DIR, 'STFService.apk')
  : path.resolve(BASE_DIR, '..', 'STFService.apk');
const UPLOADS_DIR = path.join(BASE_DIR, 'uploads');
const SCREENSHOTS_DIR = path.join(BASE_DIR, 'screenshots');
const LABELS_FILE = path.join(BASE_DIR, 'device-labels.json');

// Per-device real-time CPU & RAM stats (only queried when user enables monitor)
const prevDeviceCpu = new Map(); // serial -> { idle, total }

async function getDeviceResourceStats(serial) {
  try {
    const out = await runAdb(
      ['-s', serial, 'shell', 'head -n 6 /proc/meminfo; echo "---CPU---"; head -n 1 /proc/stat'],
      5000
    );
    const [memSec = '', cpuSec = ''] = out.split('---CPU---');

    const getKb = (name) => {
      const m = memSec.match(new RegExp(`${name}:\\s+(\\d+)`, 'i'));
      return m ? Number(m[1]) : 0;
    };
    const totalKb = getKb('MemTotal');
    const availKb = getKb('MemAvailable') || getKb('MemFree') + getKb('Buffers') + getKb('Cached');
    const usedKb = Math.max(0, totalKb - availKb);
    const ramUsedMb = Math.round(usedKb / 1024);
    const ramTotalMb = Math.round(totalKb / 1024);
    const ramPercent = totalKb > 0 ? Math.round((usedKb / totalKb) * 100) : 0;

    let cpuPercent = 0;
    const cpuMatch = cpuSec.trim().match(/^cpu\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/);
    if (cpuMatch) {
      const vals = cpuMatch.slice(1).map(Number);
      const idle = vals[3] + vals[4];
      const total = vals.reduce((a, b) => a + b, 0);
      const prev = prevDeviceCpu.get(serial);
      prevDeviceCpu.set(serial, { idle, total });
      if (prev && total > prev.total) {
        cpuPercent = Math.max(0, Math.min(100, Math.round((((total - prev.total) - (idle - prev.idle)) / (total - prev.total)) * 100)));
      }
    }

    return { cpuPercent, ramUsedMb, ramTotalMb, ramPercent };
  } catch {
    return null;
  }
}

// Smart PNG capture (supports both modern exec-out AND legacy Android 4.4 pull!)
const legacyExecOutSerials = new Set();

async function capturePngSmart(serial) {
  if (!legacyExecOutSerials.has(serial)) {
    try {
      const png = await runAdbBinary(['-s', serial, 'exec-out', 'screencap', '-p'], 6000);
      if (png.length > 8 && png[0] === 0x89 && png[1] === 0x50) {
        return png;
      }
    } catch {
      // Android 4.4 (e.g. G3 Pro) does not support exec-out — remember & use pull!
      legacyExecOutSerials.add(serial);
    }
  }
  const remoteTmp = '/data/local/tmp/bp_sc.png';
  const localTmp = path.join(os.tmpdir(), `bp_sc_${serial.replace(/[^a-zA-Z0-9_-]/g, '_')}.png`);
  await runAdb(['-s', serial, 'shell', 'screencap', '-p', remoteTmp], 6000);
  await runAdb(['-s', serial, 'pull', remoteTmp, localTmp], 6000);
  const buf = fs.readFileSync(localTmp);
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50) {
    return buf;
  }
  throw new Error('Invalid PNG from legacy screencap');
}

fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

function findAdb() {
  const candidates = [
    process.env.ADB_PATH,
    path.join(VENDOR_DIR, 'adb', 'adb.exe'),
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe')
      : null,
    'adb',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (candidate === 'adb') return candidate;
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'adb';
}

const ADB = findAdb();

// Standalone auto-push of minicap & minitouch (works 100% without STF/Docker!)
async function ensureMinicapInstalled(serial, abi, sdk) {
  const check = await runAdb(['-s', serial, 'shell', 'ls /data/local/tmp/minicap /data/local/tmp/minicap.so 2>/dev/null'], 4000).catch(() => '');
  if (check.includes('minicap.so') && check.includes('/minicap')) return true;

  const prebuilt = path.join(VENDOR_DIR, 'minicap', 'prebuilt');
  const binPath = path.join(prebuilt, abi, 'bin', 'minicap');
  const soPath = path.join(prebuilt, abi, 'lib', `android-${sdk}`, 'minicap.so');
  if (!fs.existsSync(binPath) || !fs.existsSync(soPath)) return false;

  await runAdb(['-s', serial, 'push', binPath, '/data/local/tmp/minicap'], 15000);
  await runAdb(['-s', serial, 'push', soPath, '/data/local/tmp/minicap.so'], 15000);
  await runAdb(['-s', serial, 'shell', 'chmod 755 /data/local/tmp/minicap /data/local/tmp/minicap.so'], 5000);
  return true;
}

async function ensureMinitouchInstalled(serial, abi) {
  const check = await runAdb(['-s', serial, 'shell', 'ls /data/local/tmp/minitouch 2>/dev/null'], 4000).catch(() => '');
  if (check.includes('/minitouch')) return true;

  const binPath = path.join(VENDOR_DIR, 'minitouch', 'prebuilt', abi, 'bin', 'minitouch');
  if (!fs.existsSync(binPath)) return false;

  await runAdb(['-s', serial, 'push', binPath, '/data/local/tmp/minitouch'], 15000);
  await runAdb(['-s', serial, 'shell', 'chmod 755 /data/local/tmp/minitouch'], 5000);
  return true;
}

// ============================================================================
// Persistent Device Numbering, Labels & Notes
// ============================================================================
function loadLabelsStore() {
  try {
    if (fs.existsSync(LABELS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LABELS_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // ignore
  }
  return { nextNumber: 1, devices: {} };
}

const labelsStore = loadLabelsStore();

function saveLabelsStore() {
  try {
    fs.writeFileSync(LABELS_FILE, JSON.stringify(labelsStore, null, 2), 'utf8');
  } catch {
    // ignore
  }
}

function getOrAssignDeviceLabel(serial) {
  if (!labelsStore.devices[serial]) {
    const num = labelsStore.nextNumber || 1;
    labelsStore.nextNumber = num + 1;
    labelsStore.devices[serial] = { number: num, label: '', notes: '' };
    saveLabelsStore();
  }
  return labelsStore.devices[serial];
}

// ============================================================================
// Built-in HTTP/HTTPS CONNECT Proxy (Share Windows Internet & VPN over USB!)
// ============================================================================
const proxyServer = http.createServer((clientReq, clientRes) => {
  try {
    const targetUrl = new URL(clientReq.url);
    const options = {
      hostname: targetUrl.hostname,
      port: targetUrl.port || 80,
      path: targetUrl.pathname + targetUrl.search,
      method: clientReq.method,
      headers: { ...clientReq.headers },
    };
    delete options.headers['proxy-connection'];

    const upstream = http.request(options, (upRes) => {
      clientRes.writeHead(upRes.statusCode || 502, upRes.headers);
      upRes.pipe(clientRes);
    });
    upstream.on('error', (err) => {
      if (!clientRes.headersSent) clientRes.writeHead(502);
      clientRes.end(`Proxy error: ${err.message}`);
    });
    clientReq.pipe(upstream);
  } catch (err) {
    clientRes.writeHead(400);
    clientRes.end(`Bad proxy request: ${err.message}`);
  }
});

proxyServer.on('connect', (req, clientSocket, head) => {
  const [host, portStr] = (req.url || '').split(':');
  const port = Number(portStr) || 443;
  const serverSocket = net.connect(port, host, () => {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) serverSocket.write(head);
    serverSocket.pipe(clientSocket);
    clientSocket.pipe(serverSocket);
  });
  serverSocket.on('error', () => clientSocket.destroy());
  clientSocket.on('error', () => serverSocket.destroy());
});

proxyServer.on('error', (err) => {
  console.warn(`Built-in proxy warning on port ${PROXY_PORT}: ${err.message}`);
});

proxyServer.listen(PROXY_PORT, '127.0.0.1', () => {
  console.log(`Built-in PC/VPN HTTP Proxy listening on 127.0.0.1:${PROXY_PORT}`);
});

// ============================================================================
// Built-in SOCKS5 Proxy Server (for Telegram & SOCKS5 apps via Windows VPN!)
// ============================================================================
const socksServer = net.createServer((client) => {
  let stage = 0; // 0=greeting, 1=request, 2=relay
  let buf = Buffer.alloc(0);

  client.on('error', () => client.destroy());
  client.on('data', (chunk) => {
    if (stage === 2) return;
    buf = Buffer.concat([buf, chunk]);

    if (stage === 0) {
      if (buf.length < 2) return;
      const nMethods = buf[1];
      if (buf.length < 2 + nMethods) return;
      buf = buf.subarray(2 + nMethods);
      client.write(Buffer.from([0x05, 0x00])); // SOCKS5, no auth
      stage = 1;
    }

    if (stage === 1) {
      if (buf.length < 4) return;
      const cmd = buf[1];
      const atyp = buf[3];
      if (cmd !== 0x01) {
        client.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        return;
      }

      let host = '';
      let portOffset = 0;
      if (atyp === 0x01) {
        if (buf.length < 10) return;
        host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
        portOffset = 8;
      } else if (atyp === 0x03) {
        if (buf.length < 5) return;
        const domainLen = buf[4];
        if (buf.length < 5 + domainLen + 2) return;
        host = buf.subarray(5, 5 + domainLen).toString('utf8');
        portOffset = 5 + domainLen;
      } else if (atyp === 0x04) {
        if (buf.length < 22) return;
        const parts = [];
        for (let i = 4; i < 20; i += 2) parts.push(buf.readUInt16BE(i).toString(16));
        host = parts.join(':');
        portOffset = 20;
      } else {
        client.end(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        return;
      }

      const port = buf.readUInt16BE(portOffset);
      const leftover = buf.subarray(portOffset + 2);
      stage = 2;

      const remote = net.connect(port, host, () => {
        client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        if (leftover.length > 0) remote.write(leftover);
        client.pipe(remote);
        remote.pipe(client);
      });
      remote.on('error', () => {
        try { client.end(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0])); } catch {}
        client.destroy();
      });
    }
  });
});

socksServer.on('error', (err) => {
  console.warn(`Built-in SOCKS5 proxy warning on port ${SOCKS_PORT}: ${err.message}`);
});

socksServer.listen(SOCKS_PORT, '127.0.0.1', () => {
  console.log(`Built-in PC/VPN SOCKS5 Proxy listening on 127.0.0.1:${SOCKS_PORT}`);
});

// ============================================================================
// ADB Helpers
// ============================================================================
function runAdb(args, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    execFile(
      ADB,
      args,
      { timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || stdout || err.message || '').trim();
          reject(new Error(msg || `adb exited with code ${err.code}`));
          return;
        }
        resolve((stdout || '').trim());
      }
    );
  });
}

function runAdbBinary(args, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const child = spawn(ADB, args, { windowsHide: true });
    const chunks = [];
    const errChunks = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error('adb command timed out'));
      }
    }, timeoutMs);

    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => errChunks.push(d));
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (code !== 0) {
          reject(new Error(Buffer.concat(errChunks).toString('utf8').trim() || `exit code ${code}`));
        } else {
          resolve(Buffer.concat(chunks));
        }
      }
    });
  });
}

// Raw ADB TCP socket connector
function encodeAdbPacket(cmd) {
  const buf = Buffer.from(cmd, 'utf8');
  const lenHex = buf.length.toString(16).padStart(4, '0');
  return Buffer.concat([Buffer.from(lenHex, 'ascii'), buf]);
}

function openAdbLocalSocket(serial, socketSpec, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(ADB_PORT, ADB_HOST);
    let stage = 'transport';
    let acc = Buffer.alloc(0);
    let done = false;

    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        sock.destroy();
        reject(new Error(`Timeout opening ${socketSpec} on ${serial}`));
      }
    }, timeoutMs);

    function fail(err) {
      if (!done) {
        done = true;
        clearTimeout(timer);
        sock.destroy();
        reject(err);
      }
    }

    sock.on('error', fail);
    sock.on('connect', () => {
      sock.write(encodeAdbPacket(`host:transport:${serial}`));
    });

    function onData(chunk) {
      acc = Buffer.concat([acc, chunk]);
      while (acc.length >= 4) {
        const status = acc.subarray(0, 4).toString('ascii');
        if (status === 'OKAY') {
          acc = acc.subarray(4);
          if (stage === 'transport') {
            stage = 'service';
            sock.write(encodeAdbPacket(socketSpec));
          } else {
            done = true;
            clearTimeout(timer);
            sock.removeListener('data', onData);
            sock.removeListener('error', fail);
            resolve({ socket: sock, leftover: acc });
            return;
          }
        } else if (status === 'FAIL') {
          if (acc.length < 8) return;
          const msgLen = parseInt(acc.subarray(4, 8).toString('ascii'), 16);
          if (acc.length < 8 + msgLen) return;
          const msg = acc.subarray(8, 8 + msgLen).toString('utf8');
          fail(new Error(`ADB ${stage} failed: ${msg}`));
          return;
        } else {
          fail(new Error(`Unexpected ADB response: ${status}`));
          return;
        }
      }
    }

    sock.on('data', onData);
  });
}

// ============================================================================
// Fixed STFService Protobuf Clipboard (waits for exact response ID!)
// ============================================================================
function encodeVarint(value) {
  const bytes = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function decodeVarint(buf, offset) {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const b = buf[pos++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value: result >>> 0, next: pos };
    shift += 7;
    if (shift > 35) return null;
  }
  return null;
}

function encodeLengthDelimited(fieldNum, buf) {
  const tag = encodeVarint((fieldNum << 3) | 2);
  const len = encodeVarint(buf.length);
  return Buffer.concat([tag, len, buf]);
}

function encodeVarintField(fieldNum, val) {
  const tag = encodeVarint((fieldNum << 3) | 0);
  return Buffer.concat([tag, encodeVarint(val)]);
}

function parseEnvelopeHeader(envBuf) {
  let pos = 0;
  let id = null;
  let type = null;
  while (pos < envBuf.length) {
    const tagRes = decodeVarint(envBuf, pos);
    if (!tagRes) break;
    pos = tagRes.next;
    const fieldNum = tagRes.value >>> 3;
    const wireType = tagRes.value & 7;
    if (wireType === 0) {
      const valRes = decodeVarint(envBuf, pos);
      if (!valRes) break;
      pos = valRes.next;
      if (fieldNum === 1) id = valRes.value;
      if (fieldNum === 2) type = valRes.value;
    } else if (wireType === 2) {
      const lenRes = decodeVarint(envBuf, pos);
      if (!lenRes) break;
      pos = lenRes.next + lenRes.value;
    } else if (wireType === 5) {
      pos += 4;
    } else if (wireType === 1) {
      pos += 8;
    } else {
      break;
    }
  }
  return { id, type };
}

function buildSetClipboardFrame(text, id) {
  const reqMsg = Buffer.concat([
    encodeVarintField(1, 1), // ClipboardType.TEXT
    encodeLengthDelimited(2, Buffer.from(text, 'utf8')),
  ]);
  const envelope = Buffer.concat([
    encodeVarintField(1, id),
    encodeVarintField(2, 9), // MessageType.SET_CLIPBOARD
    encodeLengthDelimited(3, reqMsg),
  ]);
  return Buffer.concat([encodeVarint(envelope.length), envelope]);
}

let clipboardSeqId = 100;

async function ensureStfServiceRunning(serial) {
  try {
    const check = await openAdbLocalSocket(serial, 'localabstract:stfservice', 1200);
    check.socket.destroy();
    return true;
  } catch {
    // Not running yet — check if installed
  }

  const pkgPath = await runAdb(['-s', serial, 'shell', 'pm', 'path', 'jp.co.cyberagent.stf'], 5000).catch(() => '');
  if (!pkgPath.includes('package:')) {
    if (fs.existsSync(STF_SERVICE_APK)) {
      await installApkOnDevice(serial, STF_SERVICE_APK);
    } else {
      throw new Error('STFService.apk not installed on device');
    }
  }

  // Launch STFService (Android 8+ requires start-foreground-service!)
  await runAdb(
    [
      '-s',
      serial,
      'shell',
      'am start-foreground-service --user 0 -a jp.co.cyberagent.stf.ACTION_START -n jp.co.cyberagent.stf/.Service 2>/dev/null || am startservice --user 0 -a jp.co.cyberagent.stf.ACTION_START -n jp.co.cyberagent.stf/.Service 2>/dev/null || am startservice -a jp.co.cyberagent.stf.ACTION_START -n jp.co.cyberagent.stf/.Service',
    ],
    6000
  ).catch(() => {});

  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const test = await openAdbLocalSocket(serial, 'localabstract:stfservice', 1200);
      test.socket.destroy();
      return true;
    } catch {
      // retry
    }
  }
  return false;
}

async function setClipboardViaStfService(serial, text) {
  await ensureStfServiceRunning(serial);
  const reqId = ++clipboardSeqId;
  const { socket, leftover } = await openAdbLocalSocket(serial, 'localabstract:stfservice', 5000);

  return new Promise((resolve, reject) => {
    let settled = false;
    let buf = leftover || Buffer.alloc(0);

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(new Error('STFService clipboard response timed out'));
      }
    }, 4500);

    function checkFrames() {
      while (buf.length > 0) {
        const lenRes = decodeVarint(buf, 0);
        if (!lenRes) return;
        const total = lenRes.next + lenRes.value;
        if (buf.length < total) return;
        const envBuf = buf.subarray(lenRes.next, total);
        buf = buf.subarray(total);

        const hdr = parseEnvelopeHeader(envBuf);
        // Wait specifically for our request ID or SET_CLIPBOARD (9) reply!
        if (hdr.id === reqId || hdr.type === 9) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            socket.end();
            resolve('Clipboard updated via STFService');
            return;
          }
        }
      }
    }

    socket.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      checkFrames();
    });

    socket.write(buildSetClipboardFrame(text, reqId));
    if (buf.length > 0) checkFrames();
  });
}

// ============================================================================
// Instant Minitouch Client (~5ms latency per tap/swipe!)
// ============================================================================
const minitouchClients = new Map(); // serial -> MinitouchClient

class MinitouchClient {
  constructor(serial) {
    this.serial = serial;
    this.sock = null;
    this.proc = null;
    this.maxX = 720;
    this.maxY = 1280;
    this.maxPressure = 50;
    this.ready = false;
    this.unsupported = false;
    this.connecting = null;
    this.socketName = `minitouch_bp_${serial.replace(/[^a-zA-Z0-9]/g, '').slice(-8)}`;
  }

  async ensureConnected() {
    if (this.unsupported) return false;
    if (this.ready && this.sock && !this.sock.destroyed) return true;
    if (this.connecting) return this.connecting;

    this.connecting = (async () => {
      try {
        const meta = await getDeviceMeta(this.serial);
        // On Android 10+ (SDK >= 29), SELinux blocks minitouch from /dev/input;
        // use universal fast `adb shell input tap/swipe` (~90ms, works on ALL brands/models!).
        if (meta.sdk && Number(meta.sdk) >= 29) {
          this.unsupported = true;
          return false;
        }
        if (meta.abi) await ensureMinitouchInstalled(this.serial, meta.abi).catch(() => {});
        // Launch our own dedicated minitouch instance so it NEVER conflicts with STF!
        await runAdb(
          ['-s', this.serial, 'shell', `pkill -f "minitouch -n ${this.socketName}" 2>/dev/null || true`],
          3000
        ).catch(() => {});

        let blockedBySelinux = false;
        this.proc = spawn(
          ADB,
          ['-s', this.serial, 'shell', `/data/local/tmp/minitouch -n ${this.socketName}`],
          { windowsHide: true }
        );
        const checkUnsupported = (chunk) => {
          const text = chunk.toString('utf8');
          if (/using Android InputManager|Unable to find a suitable touch device|Permission denied/i.test(text)) {
            blockedBySelinux = true;
          }
        };
        this.proc.stderr.on('data', checkUnsupported);
        this.proc.stdout.on('data', checkUnsupported);
        this.proc.on('exit', () => {
          this.ready = false;
          this.proc = null;
        });

        let conn = null;
        for (let attempt = 0; attempt < 12; attempt++) {
          await new Promise((r) => setTimeout(r, 100));
          if (blockedBySelinux) {
            this.unsupported = true;
            throw new Error('minitouch blocked by SELinux — using universal input');
          }
          try {
            conn = await openAdbLocalSocket(this.serial, `localabstract:${this.socketName}`, 1500);
            break;
          } catch {
            // retry
          }
        }
        if (!conn || blockedBySelinux) throw new Error('minitouch socket not ready');

        const { socket, leftover } = conn;
        this.sock = socket;
        let headerBuf = leftover ? leftover.toString('utf8') : '';

        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 600);
          const onData = (chunk) => {
            headerBuf += chunk.toString('utf8');
            const m = headerBuf.match(/\^\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/);
            if (m) {
              this.maxX = Number(m[2]) || 720;
              this.maxY = Number(m[3]) || 1280;
              this.maxPressure = Math.max(1, Math.min(50, Number(m[4]) || 50));
              clearTimeout(timer);
              socket.removeListener('data', onData);
              resolve();
            }
          };
          socket.on('data', onData);
          if (headerBuf) onData(Buffer.alloc(0));
        });

        this.ready = true;
        socket.on('close', () => {
          this.ready = false;
          this.sock = null;
        });
        socket.on('error', () => {
          this.ready = false;
          this.sock = null;
        });
        return true;
      } catch {
        this.ready = false;
        if (this.sock) { try { this.sock.destroy(); } catch {} this.sock = null; }
        if (this.proc) { try { this.proc.kill(); } catch {} this.proc = null; }
        return false;
      } finally {
        this.connecting = null;
      }
    })();

    return this.connecting;
  }

  async tap(xNorm, yNorm) {
    const ok = await this.ensureConnected();
    if (!ok) return false;
    const x = Math.round(Math.max(0, Math.min(1, xNorm)) * this.maxX);
    const y = Math.round(Math.max(0, Math.min(1, yNorm)) * this.maxY);
    this.sock.write(`d 0 ${x} ${y} ${this.maxPressure}\nc\nu 0\nc\n`);
    return true;
  }

  async swipe(x1Norm, y1Norm, x2Norm, y2Norm, durationMs = 200) {
    const ok = await this.ensureConnected();
    if (!ok) return false;
    const x1 = Math.round(Math.max(0, Math.min(1, x1Norm)) * this.maxX);
    const y1 = Math.round(Math.max(0, Math.min(1, y1Norm)) * this.maxY);
    const x2 = Math.round(Math.max(0, Math.min(1, x2Norm)) * this.maxX);
    const y2 = Math.round(Math.max(0, Math.min(1, y2Norm)) * this.maxY);

    const steps = Math.max(4, Math.min(14, Math.round(durationMs / 25)));
    const stepDelay = Math.max(10, Math.round(durationMs / steps));

    this.sock.write(`d 0 ${x1} ${y1} ${this.maxPressure}\nc\n`);
    for (let i = 1; i <= steps; i++) {
      await new Promise((r) => setTimeout(r, stepDelay));
      if (!this.ready || !this.sock || this.sock.destroyed) return false;
      const t = i / steps;
      const x = Math.round(x1 + (x2 - x1) * t);
      const y = Math.round(y1 + (y2 - y1) * t);
      this.sock.write(`m 0 ${x} ${y} ${this.maxPressure}\nc\n`);
    }
    this.sock.write('u 0\nc\n');
    return true;
  }
}

function getMinitouch(serial) {
  let c = minitouchClients.get(serial);
  if (!c) {
    c = new MinitouchClient(serial);
    minitouchClients.set(serial, c);
  }
  return c;
}

// ============================================================================
// Rich Device Metadata (matching STF device columns)
// ============================================================================
const deviceMetaCache = new Map();
const publicIpCache = new Map(); // serial -> { ip, ts }

async function getDevicePublicIp(serial, force = false) {
  const cached = publicIpCache.get(serial);
  if (cached && !force && Date.now() - cached.ts < 60000) {
    return cached.ip;
  }
  try {
    const cmd = `p=$(settings get global http_proxy); if [ -n "$p" ] && [ "$p" != "null" ] && [ "$p" != ":0" ]; then curl -s --max-time 5 -x "http://$p" http://ip-api.com/line/?fields=query,countryCode 2>/dev/null || curl -s --max-time 5 -x "http://$p" https://api.ipify.org 2>/dev/null; else curl -s --max-time 5 http://ip-api.com/line/?fields=query,countryCode 2>/dev/null || curl -s --max-time 5 https://api.ipify.org 2>/dev/null; fi`;
    const out = await runAdb(['-s', serial, 'shell', cmd], 8000);
    const lines = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const ipLine = lines.find((l) => /^\d+\.\d+\.\d+\.\d+$/.test(l));
    const ccLine = lines.find((l) => /^[A-Z]{2}$/.test(l));
    let ipStr = '';
    if (ipLine && ccLine) {
      ipStr = `${ipLine} (${ccLine})`;
    } else if (ipLine) {
      ipStr = ipLine;
    }
    const val = ipStr || 'Offline';
    publicIpCache.set(serial, { ip: val, ts: Date.now() });
    return val;
  } catch {
    return cached?.ip || '—';
  }
}

const BATTERY_HEALTH_MAP = {
  1: 'Unknown',
  2: 'Good',
  3: 'Overheat',
  4: 'Dead',
  5: 'Over Voltage',
  6: 'Failed',
  7: 'Cold',
};

const BATTERY_STATUS_MAP = {
  1: 'Unknown',
  2: 'Charging',
  3: 'Discharging',
  4: 'Not Charging',
  5: 'Full',
};

async function getDeviceMeta(serial, forceRefresh = false) {
  const cached = deviceMetaCache.get(serial);
  if (cached && !forceRefresh && Date.now() - cached.updatedAt < 15000) {
    const lbl = getOrAssignDeviceLabel(serial);
    return { ...cached, number: lbl.number, label: lbl.label, notes: lbl.notes || '' };
  }

  let width = 720;
  let height = 1280;
  let model = serial;
  let product = '';
  let manufacturer = '';
  let androidVersion = '';
  let sdk = '';
  let abi = '';
  let cpuPlatform = '';
  let carrier = '';
  let ip = '';
  let battery = null;
  let batteryHealth = '';
  let batteryStatus = '';
  let batteryTemp = null;

  try {
    const infoCmd = [
      'wm size',
      'echo "---PROPS---"',
      'getprop ro.product.model',
      'getprop ro.product.name',
      'getprop ro.product.manufacturer',
      'getprop ro.build.version.release',
      'getprop ro.build.version.sdk',
      'getprop ro.product.cpu.abi',
      'getprop ro.board.platform',
      'getprop gsm.operator.alpha',
      'echo "---IP---"',
      'ip -f inet addr show wlan0 2>/dev/null | grep inet || true',
      'echo "---BAT---"',
      'dumpsys battery',
    ].join('; ');

    const out = await runAdb(['-s', serial, 'shell', infoCmd], 7000);
    const [sizeSec = '', rest1 = ''] = out.split('---PROPS---');
    const [propsSec = '', rest2 = ''] = rest1.split('---IP---');
    const [ipSec = '', batSec = ''] = rest2.split('---BAT---');

    const overrideMatch = sizeSec.match(/Override size:\s*(\d+)x(\d+)/i);
    const physicalMatch = sizeSec.match(/Physical size:\s*(\d+)x(\d+)/i);
    const match = overrideMatch || physicalMatch;
    if (match) {
      width = Number(match[1]);
      height = Number(match[2]);
    }

    const pLines = propsSec.trim().split(/\r?\n/).map((s) => s.trim());
    if (pLines[0]) model = pLines[0];
    product = pLines[1] || '';
    manufacturer = pLines[2] || '';
    androidVersion = pLines[3] || '';
    sdk = pLines[4] || '';
    abi = pLines[5] || '';
    cpuPlatform = pLines[6] || '';
    carrier = pLines[7] || '';

    const ipMatch = ipSec.match(/inet\s+(\d+\.\d+\.\d+\.\d+)/);
    if (ipMatch) ip = ipMatch[1];

    const lvl = batSec.match(/level:\s*(\d+)/i);
    if (lvl) battery = Number(lvl[1]);
    const hlth = batSec.match(/health:\s*(\d+)/i);
    if (hlth) batteryHealth = BATTERY_HEALTH_MAP[Number(hlth[1])] || hlth[1];
    const stat = batSec.match(/status:\s*(\d+)/i);
    if (stat) batteryStatus = BATTERY_STATUS_MAP[Number(stat[1])] || stat[1];
    const tmp = batSec.match(/temperature:\s*(\d+)/i);
    if (tmp) batteryTemp = (Number(tmp[1]) / 10).toFixed(1) + '°C';
  } catch {
    // keep defaults
  }

  const lbl = getOrAssignDeviceLabel(serial);
  if (lbl.lastModel !== model || lbl.lastOs !== androidVersion) {
    lbl.lastModel = model;
    lbl.lastOs = androidVersion;
    lbl.lastScreen = `${width}x${height}`;
    saveLabelsStore();
  }
  const publicIp = await getDevicePublicIp(serial, forceRefresh);
  const meta = {
    serial,
    number: lbl.number,
    label: lbl.label,
    notes: lbl.notes || '',
    width,
    height,
    screen: `${width}x${height}`,
    model,
    product,
    manufacturer,
    androidVersion,
    sdk,
    abi,
    cpuPlatform,
    carrier,
    network: ip || 'No Wi-Fi IP',
    publicIp,
    battery,
    batteryHealth,
    batteryStatus,
    batteryTemp,
    updatedAt: Date.now(),
  };
  deviceMetaCache.set(serial, meta);
  return meta;
}

async function listDevices() {
  const out = await runAdb(['devices', '-l'], 8000);
  const lines = out.split(/\r?\n/).slice(1).map((l) => l.trim()).filter(Boolean);
  const devices = [];
  const seenSerials = new Set();

  for (const line of lines) {
    const parts = line.split(/\s+/);
    const serial = parts[0];
    const state = parts[1];
    if (!serial || !state) continue;
    seenSerials.add(serial);

    if (state === 'device') {
      const meta = await getDeviceMeta(serial);
      devices.push({ ...meta, state, online: true });
    } else {
      const lbl = getOrAssignDeviceLabel(serial);
      devices.push({
        serial,
        number: lbl.number,
        label: lbl.label,
        notes: lbl.notes || '',
        state,
        online: false,
        model: lbl.lastModel || serial,
        androidVersion: lbl.lastOs || '',
        width: 720,
        height: 1280,
        screen: lbl.lastScreen || '720x1280',
        battery: null,
      });
    }
  }

  // Include previously known devices from labelsStore as offline so their #number is preserved!
  for (const [serial, lbl] of Object.entries(labelsStore.devices || {})) {
    if (seenSerials.has(serial)) continue;
    devices.push({
      serial,
      number: lbl.number,
      label: lbl.label || '',
      notes: lbl.notes || '',
      state: 'offline',
      online: false,
      model: lbl.lastModel || serial,
      androidVersion: lbl.lastOs || '',
      width: 720,
      height: 1280,
      screen: lbl.lastScreen || '',
      battery: null,
    });
  }

  devices.sort((a, b) => (a.number || 999) - (b.number || 999));
  return devices;
}

// ============================================================================
// Pure Node.js RFC 6455 WebSocket Binary Frame Encoder (ZERO buffering!)
// ============================================================================
function encodeWsBinaryFrame(payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x82; // FIN + binary opcode
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x82;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x82;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

// ============================================================================
// Ultra-Fast 30 FPS Minicap Broadcaster (WebSocket Binary + MJPEG fallback)
// ============================================================================
const deviceStreams = new Map();

class MinicapBroadcaster {
  constructor(serial) {
    this.serial = serial;
    this.wsClients = new Set();
    this.mjpegClients = new Set();
    this.lastFrame = null;
    this.proc = null;
    this.sock = null;
    this.running = false;
    this.starting = false;
    this.idleTimer = null;
    this.socketName = `minicap_bp_${serial.replace(/[^a-zA-Z0-9]/g, '').slice(-8)}`;
  }

  get clientCount() {
    return this.wsClients.size + this.mjpegClients.size;
  }

  scheduleIdleStop() {
    if (this.clientCount === 0) {
      this.idleTimer = setTimeout(() => {
        if (this.clientCount === 0) this.stop();
      }, 8000);
    }
  }

  addWsClient(socket) {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.wsClients.add(socket);

    if (this.lastFrame) {
      this.sendWsFrame(socket, this.lastFrame);
    }

    const cleanup = () => {
      this.wsClients.delete(socket);
      this.scheduleIdleStop();
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);

    if (!this.running && !this.starting) {
      this.start();
    }
  }

  addMjpegClient(res) {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.mjpegClients.add(res);

    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      Connection: 'close',
    });

    if (this.lastFrame) {
      this.sendMjpegFrame(res, this.lastFrame);
    }

    res.on('close', () => {
      this.mjpegClients.delete(res);
      this.scheduleIdleStop();
    });

    if (!this.running && !this.starting) {
      this.start();
    }
  }

  sendWsFrame(socket, jpegBuf) {
    if (socket.destroyed || !socket.writable) {
      this.wsClients.delete(socket);
      return;
    }
    // Drop frame if client socket is backed up (zero lag buildup!)
    if (socket.writableLength > 150000) return;
    try {
      socket.write(encodeWsBinaryFrame(jpegBuf));
    } catch {
      this.wsClients.delete(socket);
    }
  }

  sendMjpegFrame(res, jpegBuf) {
    if (res.writableEnded || res.destroyed) return;
    try {
      res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpegBuf.length}\r\n\r\n`);
      res.write(jpegBuf);
      res.write('\r\n');
    } catch {
      this.mjpegClients.delete(res);
    }
  }

  broadcast(jpegBuf) {
    this.lastFrame = jpegBuf;
    for (const sock of this.wsClients) this.sendWsFrame(sock, jpegBuf);
    for (const res of this.mjpegClients) this.sendMjpegFrame(res, jpegBuf);
  }

  async start() {
    if (this.starting || this.running) return;
    this.starting = true;
    try {
      const meta = await getDeviceMeta(this.serial);
      if (meta.abi && meta.sdk) {
        await ensureMinicapInstalled(this.serial, meta.abi, meta.sdk).catch(() => {});
      }
      const w = meta.width || 720;
      const h = meta.height || 1280;
      const scale = Math.min(1, 420 / Math.max(1, w));
      const vw = Math.max(160, Math.round((w * scale) / 2) * 2);
      const vh = Math.max(240, Math.round((h * scale) / 2) * 2);

      await runAdb(
        ['-s', this.serial, 'shell', `pkill -f "minicap -n ${this.socketName}" 2>/dev/null || true`],
        3000
      ).catch(() => {});

      // 30 FPS with -S (skip frames if slow) for STF-grade real-time responsiveness!
      const cmd = `LD_LIBRARY_PATH=/data/local/tmp /data/local/tmp/minicap -n ${this.socketName} -P ${w}x${h}@${vw}x${vh}/0 -Q 72 -S -r 30`;
      this.proc = spawn(ADB, ['-s', this.serial, 'shell', cmd], { windowsHide: true });

      this.proc.on('exit', () => {
        if (this.running) {
          this.running = false;
          this.proc = null;
          if (this.clientCount > 0) setTimeout(() => this.start(), 1200);
        }
      });

      let conn = null;
      for (let attempt = 0; attempt < 15; attempt++) {
        await new Promise((r) => setTimeout(r, 120));
        try {
          conn = await openAdbLocalSocket(this.serial, `localabstract:${this.socketName}`, 2000);
          break;
        } catch {
          // retry
        }
      }

      if (!conn) throw new Error('Could not connect to minicap socket');

      this.running = true;
      this.starting = false;
      this.sock = conn.socket;
      this.readMinicapStream(conn.socket, conn.leftover);
    } catch {
      this.starting = false;
      this.stopProc();
      // Fallback for older devices like G3 Pro (Android 4.4 SDK 19) where minicap cannot link!
      if (this.clientCount > 0) this.startScreencapFallback();
    }
  }

  startScreencapFallback() {
    if (this.fallbackTimer || this.clientCount === 0) return;
    let busy = false;
    this.fallbackTimer = setInterval(async () => {
      if (this.clientCount === 0) {
        clearInterval(this.fallbackTimer);
        this.fallbackTimer = null;
        return;
      }
      if (busy) return;
      busy = true;
      try {
        const png = await capturePngSmart(this.serial);
        this.broadcast(png);
      } catch {
        // ignore transient frame error
      } finally {
        busy = false;
      }
    }, 350);
  }

  readMinicapStream(sock, initialBuf) {
    let readBannerBytes = 0;
    let bannerLength = 2;
    let readFrameBytes = 0;
    let frameBodyLength = 0;
    let frameBody = Buffer.alloc(0);

    const processChunk = (chunk) => {
      let cursor = 0;
      const len = chunk.length;
      while (cursor < len) {
        if (readBannerBytes < bannerLength) {
          if (readBannerBytes === 1) bannerLength = chunk[cursor];
          cursor += 1;
          readBannerBytes += 1;
        } else if (readFrameBytes < 4) {
          frameBodyLength += (chunk[cursor] << (readFrameBytes * 8)) >>> 0;
          cursor += 1;
          readFrameBytes += 1;
        } else {
          const remaining = len - cursor;
          if (remaining >= frameBodyLength) {
            frameBody = Buffer.concat([frameBody, chunk.subarray(cursor, cursor + frameBodyLength)]);
            if (frameBody.length > 2 && frameBody[0] === 0xff && frameBody[1] === 0xd8) {
              this.broadcast(frameBody);
            }
            cursor += frameBodyLength;
            frameBodyLength = 0;
            readFrameBytes = 0;
            frameBody = Buffer.alloc(0);
          } else {
            frameBody = Buffer.concat([frameBody, chunk.subarray(cursor, len)]);
            frameBodyLength -= remaining;
            cursor = len;
          }
        }
      }
    };

    if (initialBuf && initialBuf.length > 0) processChunk(initialBuf);
    sock.on('data', processChunk);
    sock.on('close', () => {
      this.sock = null;
      this.running = false;
      this.stopProc();
      if (this.clientCount > 0) setTimeout(() => this.start(), 1200);
    });
    sock.on('error', () => sock.destroy());
  }

  stopProc() {
    if (this.sock) {
      try { this.sock.destroy(); } catch {}
      this.sock = null;
    }
    if (this.proc) {
      try { this.proc.kill(); } catch {}
      this.proc = null;
    }
  }

  stop() {
    this.running = false;
    this.starting = false;
    if (this.fallbackTimer) {
      clearInterval(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    this.stopProc();
  }
}

function getBroadcaster(serial) {
  let b = deviceStreams.get(serial);
  if (!b) {
    b = new MinicapBroadcaster(serial);
    deviceStreams.set(serial, b);
  }
  return b;
}

// ============================================================================
// Actions
// ============================================================================
function escapeAdbInputText(text) {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/ /g, '%s')
    .replace(/(["'`$&|;<>()\\*?[\]#~!])/g, '\\$1');
}

function escapeShellSingleQuote(str) {
  return `'${String(str).replace(/'/g, `'\\''`)}'`;
}

async function installApkOnDevice(serial, localApkPath) {
  const remotePath = '/data/local/tmp/baz_install.apk';
  await runAdb(['-s', serial, 'push', localApkPath, remotePath], 120000);
  try {
    const out = await runAdb(
      ['-s', serial, 'shell', 'pm', 'install', '-r', '-d', '-i', 'com.glocalme.appstore', remotePath],
      120000
    );
    if (/Success/i.test(out)) return out;
    const fallbackOut = await runAdb(['-s', serial, 'shell', 'pm', 'install', '-r', '-d', remotePath], 120000);
    if (/Success/i.test(fallbackOut)) return fallbackOut;
    throw new Error(out || fallbackOut || 'pm install failed');
  } finally {
    await runAdb(['-s', serial, 'shell', 'rm', '-f', remotePath], 5000).catch(() => {});
  }
}

const activeProxySerials = new Set(); // Track devices with PC VPN proxy enabled for auto-cleanup on exit

async function clearDeviceProxy(serial, port = PROXY_PORT) {
  await runAdb(
    [
      '-s',
      serial,
      'shell',
      'settings put global http_proxy :0; settings delete global http_proxy; settings delete global global_http_proxy_host; settings delete global global_http_proxy_port',
    ],
    10000
  ).catch(() => {});
  await runAdb(['-s', serial, 'reverse', '--remove', `tcp:${port}`], 5000).catch(() => {});
  await runAdb(['-s', serial, 'reverse', '--remove', `tcp:${SOCKS_PORT}`], 5000).catch(() => {});
  activeProxySerials.delete(serial);
  publicIpCache.delete(serial);
  deviceMetaCache.delete(serial);
}

async function executeActionOnDevice(serial, action, payload = {}) {
  switch (action) {
    case 'wifi_on':
      return runAdb(['-s', serial, 'shell', 'svc', 'wifi', 'enable']);
    case 'wifi_off':
      return runAdb(['-s', serial, 'shell', 'svc', 'wifi', 'disable']);
    case 'wifi_connect': {
      const ssid = String(payload.ssid || '').trim();
      const password = String(payload.password || '');
      const security = String(payload.security || (password ? 'wpa2' : 'open'));
      if (!ssid) throw new Error('SSID is required');
      await runAdb(['-s', serial, 'shell', 'svc', 'wifi', 'enable']).catch(() => {});
      // 1) Try Android 11+ native cmd wifi
      try {
        const cmdArgs = ['-s', serial, 'shell', 'cmd', 'wifi', 'connect-network', ssid, security];
        if (security !== 'open' && password) cmdArgs.push(password);
        const res = await runAdb(cmdArgs, 12000);
        if (!/unknown command|not found|error|no shell/i.test(res)) return res || `Connected to ${ssid}`;
      } catch {
        // Android 8-10 fallback below
      }
      // 2) Automated UI connect via uiautomator dump on Android 8-10!
      await runAdb(['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_WAKEUP']).catch(() => {});
      await runAdb(['-s', serial, 'shell', 'am', 'start', '-a', 'android.settings.WIFI_SETTINGS'], 8000);
      await new Promise((r) => setTimeout(r, 1800));

      const dumpUi = async () => {
        await runAdb(['-s', serial, 'shell', 'uiautomator', 'dump', '/data/local/tmp/wifi_ui.xml'], 8000);
        return runAdb(['-s', serial, 'shell', 'cat', '/data/local/tmp/wifi_ui.xml'], 5000);
      };

      const findBoundsCenter = (xml, matcher) => {
        const nodeRegex = /<node\b[^>]*>/g;
        let m;
        while ((m = nodeRegex.exec(xml)) !== null) {
          const tag = m[0];
          if (matcher(tag)) {
            const b = tag.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
            if (b) {
              return {
                x: Math.round((Number(b[1]) + Number(b[3])) / 2),
                y: Math.round((Number(b[2]) + Number(b[4])) / 2),
              };
            }
          }
        }
        return null;
      };

      const escXml = ssid.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
      let target = null;
      for (let scroll = 0; scroll < 3; scroll++) {
        const xml = await dumpUi();
        target = findBoundsCenter(xml, (tag) => tag.includes(`text="${escXml}"`));
        if (target) break;
        await runAdb(['-s', serial, 'shell', 'input', 'swipe', '360', '950', '360', '350', '280'], 5000).catch(() => {});
        await new Promise((r) => setTimeout(r, 900));
      }

      if (!target) {
        return `Wi-Fi settings opened, but "${ssid}" was not visible on screen`;
      }

      await runAdb(['-s', serial, 'shell', 'input', 'tap', String(target.x), String(target.y)], 5000);
      await new Promise((r) => setTimeout(r, 1100));

      const dialogXml = await dumpUi();
      const editBox = findBoundsCenter(
        dialogXml,
        (tag) => tag.includes('class="android.widget.EditText"') || tag.includes('resource-id="com.android.settings:id/password"')
      );
      if (editBox && password) {
        await runAdb(['-s', serial, 'shell', 'input', 'tap', String(editBox.x), String(editBox.y)], 5000);
        await new Promise((r) => setTimeout(r, 300));
        await runAdb(['-s', serial, 'shell', 'input', 'text', escapeAdbInputText(password)], 8000);
        await new Promise((r) => setTimeout(r, 300));
      }

      const connectBtn = findBoundsCenter(
        dialogXml,
        (tag) =>
          tag.includes('resource-id="android:id/button1"') ||
          /text="(Connect|اتصال|وصل شدن)"/i.test(tag)
      );
      if (connectBtn) {
        await runAdb(['-s', serial, 'shell', 'input', 'tap', String(connectBtn.x), String(connectBtn.y)], 5000);
        return `Connecting to "${ssid}"`;
      }
      return `Tapped "${ssid}" (already saved or open)`;
    }
    case 'bluetooth_on':
      return runAdb([
        '-s',
        serial,
        'shell',
        'svc bluetooth enable 2>/dev/null || (settings put global bluetooth_on 1 && service call bluetooth_manager 6 >/dev/null 2>&1)',
      ]);
    case 'bluetooth_off':
      return runAdb([
        '-s',
        serial,
        'shell',
        'svc bluetooth disable 2>/dev/null || (settings put global bluetooth_on 0 && service call bluetooth_manager 8 >/dev/null 2>&1)',
      ]);
    case 'airplane_on':
      // Try Android 10+ cmd connectivity first; on Android 8-9 disable radios + set flag cleanly
      return runAdb([
        '-s',
        serial,
        'shell',
        'cmd connectivity airplane-mode enable 2>/dev/null || (settings put global airplane_mode_on 1; svc wifi disable; svc data disable; svc bluetooth disable 2>/dev/null; am broadcast -a android.intent.action.AIRPLANE_MODE --ez state true >/dev/null 2>&1 || true)',
      ]);
    case 'airplane_off':
      // Properly turns OFF airplane mode & re-enables radios even on Android 8.1 where broadcast is protected!
      return runAdb([
        '-s',
        serial,
        'shell',
        'cmd connectivity airplane-mode disable 2>/dev/null || (settings put global airplane_mode_on 0; am broadcast -a android.intent.action.AIRPLANE_MODE --ez state false >/dev/null 2>&1 || true; svc wifi enable; svc data enable)',
      ]);
    case 'data_on':
      return runAdb(['-s', serial, 'shell', 'svc', 'data', 'enable']);
    case 'data_off':
      return runAdb(['-s', serial, 'shell', 'svc', 'data', 'disable']);
    case 'pc_vpn_on': {
      const targetPort = Math.max(1, Math.min(65535, Number(payload.port) || PROXY_PORT));
      await runAdb(['-s', serial, 'reverse', `tcp:${targetPort}`, `tcp:${targetPort}`], 10000);
      await runAdb(['-s', serial, 'reverse', `tcp:${SOCKS_PORT}`, `tcp:${SOCKS_PORT}`], 10000).catch(() => {});
      await runAdb(['-s', serial, 'shell', 'settings', 'put', 'global', 'http_proxy', `127.0.0.1:${targetPort}`], 10000);
      activeProxySerials.add(serial);
      publicIpCache.delete(serial);
      deviceMetaCache.delete(serial);
      return `PC/VPN Proxy enabled (HTTP :${targetPort} + SOCKS5 :${SOCKS_PORT})`;
    }
    case 'pc_vpn_off': {
      const targetPort = Math.max(1, Math.min(65535, Number(payload.port) || PROXY_PORT));
      await clearDeviceProxy(serial, targetPort);
      return 'PC/VPN Proxy completely cleared';
    }
    case 'telegram_proxy': {
      const sPort = Math.max(1, Math.min(65535, Number(payload.socksPort) || SOCKS_PORT));
      await runAdb(['-s', serial, 'reverse', `tcp:${sPort}`, `tcp:${sPort}`], 10000);
      await runAdb(
        ['-s', serial, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `tg://socks?server=127.0.0.1&port=${sPort}`],
        10000
      );
      return `Opened Telegram SOCKS5 proxy (127.0.0.1:${sPort}) — tap Connect on phone`;
    }
    case 'autorotate_on':
      return runAdb(['-s', serial, 'shell', 'settings', 'put', 'system', 'accelerometer_rotation', '1']);
    case 'autorotate_off':
      return runAdb(['-s', serial, 'shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0']);
    case 'screen_on':
      return runAdb(['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_WAKEUP']);
    case 'screen_off':
      return runAdb(['-s', serial, 'shell', 'input', 'keyevent', 'KEYCODE_SLEEP']);
    case 'stay_awake_on':
      return runAdb(['-s', serial, 'shell', 'svc', 'power', 'stayon', 'true']);
    case 'stay_awake_off':
      return runAdb(['-s', serial, 'shell', 'svc', 'power', 'stayon', 'false']);
    case 'brightness': {
      const val = Math.max(0, Math.min(255, Math.round(Number(payload.value ?? 128))));
      await runAdb(['-s', serial, 'shell', 'settings', 'put', 'system', 'screen_brightness_mode', '0']).catch(() => {});
      return runAdb(['-s', serial, 'shell', 'settings', 'put', 'system', 'screen_brightness', String(val)]);
    }
    case 'keyevent': {
      const keycode = String(payload.keycode || '').trim();
      if (!keycode) throw new Error('keycode is required');
      return runAdb(['-s', serial, 'shell', 'input', 'keyevent', keycode]);
    }
    case 'open_url': {
      const targetUrl = String(payload.url || '').trim();
      if (!targetUrl) throw new Error('URL is required');
      return runAdb(['-s', serial, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', targetUrl]);
    }
    case 'launch_app': {
      const pkg = String(payload.packageName || '').trim();
      if (!pkg) throw new Error('packageName is required');
      return runAdb([
        '-s',
        serial,
        'shell',
        'monkey',
        '-p',
        pkg,
        '-c',
        'android.intent.category.LAUNCHER',
        '1',
      ]);
    }
    case 'uninstall_app': {
      const pkg = String(payload.packageName || '').trim();
      if (!pkg) throw new Error('packageName is required');
      return runAdb(['-s', serial, 'uninstall', pkg], 60000);
    }
    case 'clear_app': {
      const pkg = String(payload.packageName || '').trim();
      if (!pkg) throw new Error('packageName is required');
      return runAdb(['-s', serial, 'shell', 'pm', 'clear', pkg]);
    }
    case 'text': {
      const txt = String(payload.text || '');
      if (!txt) throw new Error('text is required');
      if (/[^\x20-\x7E]/.test(txt)) {
        await setClipboardViaStfService(serial, txt);
        await new Promise((r) => setTimeout(r, 120));
        await runAdb(['-s', serial, 'shell', 'input', 'keyevent', '279']); // KEYCODE_PASTE
        return 'Pasted Unicode text via STFService';
      }
      return runAdb(['-s', serial, 'shell', 'input', 'text', escapeAdbInputText(txt)]);
    }
    case 'clipboard':
    case 'clipboard_paste': {
      const txt = String(payload.text || '');
      if (!txt) throw new Error('text is required');
      let method = '';
      try {
        method = await setClipboardViaStfService(serial, txt);
      } catch {
        const quoted = escapeShellSingleQuote(txt);
        await runAdb(['-s', serial, 'shell', `cmd clipboard set-text ${quoted}`]);
        method = 'Clipboard set via cmd clipboard';
      }
      if (action === 'clipboard_paste') {
        await new Promise((r) => setTimeout(r, 140));
        await runAdb(['-s', serial, 'shell', 'input', 'keyevent', '279']); // KEYCODE_PASTE
        return `${method} + Pasted`;
      }
      return method;
    }
    case 'reboot':
      return runAdb(['-s', serial, 'reboot']);
    case 'shell': {
      const command = String(payload.command || '').trim();
      if (!command) throw new Error('command is required');
      return runAdb(['-s', serial, 'shell', command], 60000);
    }
    default:
      throw new Error(`Unknown action: ${action}`);
  }
}

// ============================================================================
// HTTP + WebSocket Server
// ============================================================================
async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

async function readRawBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

function serveStaticFile(res, filePath) {
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    const pathname = parsedUrl.pathname;

    if (pathname === '/api/devices/stats' && req.method === 'GET') {
      const out = await runAdb(['devices', '-l'], 5000);
      const onlineSerials = out
        .split(/\r?\n/)
        .slice(1)
        .map((l) => l.trim().split(/\s+/))
        .filter((p) => p[0] && p[1] === 'device')
        .map((p) => p[0]);

      const stats = {};
      await Promise.all(
        onlineSerials.map(async (s) => {
          const st = await getDeviceResourceStats(s);
          if (st) stats[s] = st;
        })
      );
      return sendJson(res, 200, { stats });
    }

    if (pathname === '/api/devices/reset-numbers' && req.method === 'POST') {
      const out = await runAdb(['devices', '-l'], 8000);
      const onlineSerials = out
        .split(/\r?\n/)
        .slice(1)
        .map((l) => l.trim().split(/\s+/))
        .filter((p) => p[0] && p[1] === 'device')
        .map((p) => p[0]);

      const oldDevices = labelsStore.devices || {};
      const newDevices = {};
      let num = 1;
      for (const s of onlineSerials) {
        const prev = oldDevices[s] || {};
        newDevices[s] = {
          number: num++,
          label: prev.label || '',
          notes: prev.notes || '',
          lastModel: prev.lastModel || '',
          lastOs: prev.lastOs || '',
          lastScreen: prev.lastScreen || '',
        };
      }
      labelsStore.devices = newDevices;
      labelsStore.nextNumber = num;
      saveLabelsStore();
      deviceMetaCache.clear();
      return sendJson(res, 200, { ok: true, count: onlineSerials.length });
    }

    if (pathname === '/api/devices' && req.method === 'GET') {
      const forceIp = parsedUrl.searchParams.get('refreshIp') === '1';
      if (forceIp) {
        publicIpCache.clear();
        deviceMetaCache.clear();
      }
      const devices = await listDevices();
      return sendJson(res, 200, { devices, proxyPort: PROXY_PORT, socksPort: SOCKS_PORT });
    }

    if (pathname.startsWith('/api/devices/') && pathname.endsWith('/label') && req.method === 'POST') {
      const serial = decodeURIComponent(pathname.slice('/api/devices/'.length, -'/label'.length));
      const { number, label, notes } = await readJsonBody(req);
      const entry = getOrAssignDeviceLabel(serial);
      if (number !== undefined && number !== null && String(number).trim() !== '') {
        const parsed = Number(number);
        if (Number.isFinite(parsed) && parsed >= 1) entry.number = Math.floor(parsed);
      }
      if (label !== undefined) entry.label = String(label).trim();
      if (notes !== undefined) entry.notes = String(notes).trim();
      saveLabelsStore();
      deviceMetaCache.delete(serial);
      return sendJson(res, 200, { serial, ...entry });
    }

    if (pathname.startsWith('/api/mjpeg/') && req.method === 'GET') {
      const serial = decodeURIComponent(pathname.slice('/api/mjpeg/'.length));
      getBroadcaster(serial).addMjpegClient(res);
      return;
    }

    // File Explorer: list directory
    if (pathname.startsWith('/api/files/list/') && req.method === 'GET') {
      const serial = decodeURIComponent(pathname.slice('/api/files/list/'.length));
      const dirPath = parsedUrl.searchParams.get('path') || '/sdcard';
      const safeDir = dirPath.startsWith('/') ? dirPath : '/' + dirPath;
      try {
        const quoted = escapeShellSingleQuote(safeDir);
        const out = await runAdb(['-s', serial, 'shell', `ls -la ${quoted} 2>/dev/null || ls -l ${quoted}`], 10000);
        const entries = [];
        for (const rawLine of out.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || line.startsWith('total ')) continue;
          // Standard ls -la format: drwxrwx--x 2 root sdcard_rw 4096 2026-01-01 12:00 Name
          const m = line.match(/^([dl\-])[rwxstST\-]{9}\S*\s+\d*\s*\S+\s+\S+\s+(\d+)?\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})?\s*(.+)$/);
          if (!m) continue;
          const typeChar = m[1];
          const size = m[2] ? Number(m[2]) : 0;
          const date = m[3] || '';
          let name = (m[4] || '').trim();
          if (typeChar === 'l' && name.includes(' -> ')) name = name.split(' -> ')[0].trim();
          if (!name || name === '.' || name === '..') continue;
          entries.push({
            name,
            isDir: typeChar === 'd' || typeChar === 'l',
            size,
            date,
            fullPath: safeDir.replace(/\/+$/, '') + '/' + name,
          });
        }
        entries.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
        sendJson(res, 200, { serial, path: safeDir, entries });
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    // File Explorer: download file
    if (pathname.startsWith('/api/files/download/') && req.method === 'GET') {
      const serial = decodeURIComponent(pathname.slice('/api/files/download/'.length));
      const remotePath = parsedUrl.searchParams.get('path') || '';
      if (!remotePath) return sendJson(res, 400, { error: 'path required' });
      const base = path.basename(remotePath).replace(/[^a-zA-Z0-9._-]/g, '_') || 'file.bin';
      const localTmp = path.join(os.tmpdir(), `af_dl_${Date.now()}_${base}`);
      try {
        await runAdb(['-s', serial, 'pull', remotePath, localTmp], 60000);
        const data = fs.readFileSync(localTmp);
        fs.unlink(localTmp, () => {});
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${base}"`,
          'Content-Length': data.length,
        });
        res.end(data);
      } catch (err) {
        fs.unlink(localTmp, () => {});
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    // File Explorer: upload file
    if (pathname.startsWith('/api/files/upload/') && req.method === 'POST') {
      const serial = decodeURIComponent(pathname.slice('/api/files/upload/'.length));
      const dirPath = decodeURIComponent(String(req.headers['x-remote-dir'] || '/sdcard/Download'));
      const rawName = decodeURIComponent(String(req.headers['x-filename'] || 'upload.bin'));
      const safeName = path.basename(rawName) || 'upload.bin';
      const localTmp = path.join(os.tmpdir(), `af_up_${Date.now()}_${safeName.replace(/[^a-zA-Z0-9._-]/g, '_')}`);
      try {
        const buf = await readRawBody(req);
        fs.writeFileSync(localTmp, buf);
        const remoteDest = dirPath.replace(/\/+$/, '') + '/' + safeName;
        await runAdb(['-s', serial, 'push', localTmp, remoteDest], 120000);
        fs.unlink(localTmp, () => {});
        sendJson(res, 200, { ok: true, remotePath: remoteDest });
      } catch (err) {
        fs.unlink(localTmp, () => {});
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    // File Explorer: delete file/folder
    if (pathname.startsWith('/api/files/delete/') && req.method === 'POST') {
      const serial = decodeURIComponent(pathname.slice('/api/files/delete/'.length));
      const { remotePath } = await readJsonBody(req);
      if (!remotePath || remotePath === '/' || remotePath === '/sdcard') {
        return sendJson(res, 400, { error: 'Invalid path' });
      }
      try {
        await runAdb(['-s', serial, 'shell', `rm -rf ${escapeShellSingleQuote(remotePath)}`], 15000);
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    // Detailed Device Info
    if (pathname.startsWith('/api/device-info/') && req.method === 'GET') {
      const serial = decodeURIComponent(pathname.slice('/api/device-info/'.length));
      try {
        const meta = await getDeviceMeta(serial, true);
        const extraCmd = [
          'getprop ro.build.fingerprint',
          'echo "---DF---"',
          'df -h /data 2>/dev/null || df /data',
          'echo "---MEM---"',
          'head -n 3 /proc/meminfo',
        ].join('; ');
        const extra = await runAdb(['-s', serial, 'shell', extraCmd], 6000).catch(() => '');
        const [fp = '', rest = ''] = extra.split('---DF---');
        const [dfOut = '', memOut = ''] = rest.split('---MEM---');
        sendJson(res, 200, {
          ...meta,
          fingerprint: fp.trim(),
          storage: dfOut.trim(),
          memory: memOut.trim(),
        });
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    // Live Device Logs (logcat)
    if (pathname.startsWith('/api/logs/') && req.method === 'GET') {
      const serial = decodeURIComponent(pathname.slice('/api/logs/'.length));
      const lines = Math.max(50, Math.min(500, Number(parsedUrl.searchParams.get('lines') || 150)));
      const level = String(parsedUrl.searchParams.get('level') || 'V').toUpperCase();
      const clear = parsedUrl.searchParams.get('clear') === '1';
      try {
        if (clear) {
          await runAdb(['-s', serial, 'logcat', '-c'], 5000).catch(() => {});
          return sendJson(res, 200, { serial, logs: '' });
        }
        const filterSpec = ['V', 'D', 'I', 'W', 'E'].includes(level) ? `*:${level}` : '*:V';
        const out = await runAdb(['-s', serial, 'logcat', '-d', '-t', String(lines), '-v', 'time', filterSpec], 10000);
        sendJson(res, 200, { serial, logs: out });
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    if (pathname.startsWith('/api/wifi/scan/') && req.method === 'GET') {
      const serial = decodeURIComponent(pathname.slice('/api/wifi/scan/'.length));
      try {
        const ssids = new Set();
        // 1) Connected & saved networks from dumpsys wifi
        const wifiOut = await runAdb(['-s', serial, 'shell', 'dumpsys', 'wifi'], 10000).catch(() => '');
        for (const m of wifiOut.matchAll(/SSID:\s*"([^"]+)"/g)) {
          if (m[1] && m[1] !== '<unknown ssid>') ssids.add(m[1]);
        }
        for (const m of wifiOut.matchAll(/mWifiInfo SSID:\s*([^,\r\n]+)/g)) {
          const val = m[1].trim().replace(/^"|"$/g, '');
          if (val && val !== '<unknown ssid>') ssids.add(val);
        }
        // 2) Nearby networks from dumpsys wifiscanner (if present)
        const scanOut = await runAdb(['-s', serial, 'shell', 'dumpsys', 'wifiscanner'], 8000).catch(() => '');
        for (const m of scanOut.matchAll(/SSID:\s*([^,\r\n]+)/g)) {
          const val = m[1].trim().replace(/^"|"$/g, '');
          if (val && val !== '<unknown ssid>' && val.length < 40) ssids.add(val);
        }
        // 3) Also scan nearby Wi-Fi networks via Windows netsh wlan (if PC has Wi-Fi)
        await new Promise((resolve) => {
          execFile('netsh', ['wlan', 'show', 'networks'], { timeout: 4000, windowsHide: true }, (err, stdout) => {
            if (!err && stdout) {
              for (const m of stdout.matchAll(/SSID\s+\d+\s*:\s*(.+)/g)) {
                const val = m[1].trim();
                if (val) ssids.add(val);
              }
            }
            resolve();
          });
        });
        sendJson(res, 200, { serial, networks: Array.from(ssids).sort() });
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    if (pathname.startsWith('/api/packages/') && req.method === 'GET') {
      const serial = decodeURIComponent(pathname.slice('/api/packages/'.length));
      const mode = parsedUrl.searchParams.get('mode') || 'launchable';
      try {
        let packages = [];
        if (mode === 'all') {
          const out = await runAdb(['-s', serial, 'shell', 'pm', 'list', 'packages'], 15000);
          packages = out.split(/\r?\n/).map((l) => l.replace(/^package:/, '').trim()).filter(Boolean).sort();
        } else {
          // Include all 3rd-party apps PLUS launchable/important system apps (Chrome, Play Store, Settings, YouTube, etc.)
          const [thirdOut, allOut] = await Promise.all([
            runAdb(['-s', serial, 'shell', 'pm', 'list', 'packages', '-3'], 15000).catch(() => ''),
            runAdb(['-s', serial, 'shell', 'pm', 'list', 'packages'], 15000).catch(() => ''),
          ]);
          const set = new Set(
            thirdOut.split(/\r?\n/).map((l) => l.replace(/^package:/, '').trim()).filter(Boolean)
          );
          const importantRegex = /(chrome|youtube|vending|settings|gallery|camera|contacts|dialer|messaging|mms|calendar|clock|calculator|browser|gmail|maps|drive|files|documentsui|deskclock|gm|whatsapp|telegram|instagram)/i;
          for (const line of allOut.split(/\r?\n/)) {
            const pkg = line.replace(/^package:/, '').trim();
            if (pkg && importantRegex.test(pkg)) set.add(pkg);
          }
          packages = Array.from(set).sort();
        }
        sendJson(res, 200, { serial, packages });
      } catch (err) {
        sendJson(res, 500, { error: err.message });
      }
      return;
    }

    if (pathname === '/api/bulk/action' && req.method === 'POST') {
      const { serials = [], action, payload = {} } = await readJsonBody(req);
      if (!Array.isArray(serials) || serials.length === 0) {
        return sendJson(res, 400, { error: 'No devices selected' });
      }
      const results = await Promise.all(
        serials.map(async (serial) => {
          try {
            const output = await executeActionOnDevice(serial, action, payload);
            return { serial, ok: true, output: output || 'OK' };
          } catch (err) {
            return { serial, ok: false, error: err.message };
          }
        })
      );
      return sendJson(res, 200, { action, results });
    }

    if (pathname === '/api/bulk/install-apk' && req.method === 'POST') {
      const rawSerials = String(req.headers['x-serials'] || '');
      const serials = rawSerials.split(',').map((s) => s.trim()).filter(Boolean);
      const rawName = decodeURIComponent(String(req.headers['x-filename'] || 'app.apk'));
      const safeName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_') || 'app.apk';

      if (serials.length === 0) return sendJson(res, 400, { error: 'No devices selected' });
      const buf = await readRawBody(req);
      if (buf.length === 0) return sendJson(res, 400, { error: 'Empty APK file' });

      const apkPath = path.join(UPLOADS_DIR, safeName);
      fs.writeFileSync(apkPath, buf);

      const results = await Promise.all(
        serials.map(async (serial) => {
          try {
            const output = await installApkOnDevice(serial, apkPath);
            return { serial, ok: true, output: output || 'Success' };
          } catch (err) {
            return { serial, ok: false, error: err.message };
          }
        })
      );
      return sendJson(res, 200, { filename: safeName, results });
    }

    if (pathname === '/api/bulk/screenshot' && req.method === 'POST') {
      const { serials = [] } = await readJsonBody(req);
      if (!Array.isArray(serials) || serials.length === 0) {
        return sendJson(res, 400, { error: 'No devices selected' });
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const results = await Promise.all(
        serials.map(async (serial) => {
          try {
            const png = await capturePngSmart(serial);
            const filename = `${stamp}_${serial.replace(/[^a-zA-Z0-9_-]/g, '_')}.png`;
            fs.writeFileSync(path.join(SCREENSHOTS_DIR, filename), png);
            return { serial, ok: true, filename, url: `/screenshots/${filename}` };
          } catch (err) {
            return { serial, ok: false, error: err.message };
          }
        })
      );
      return sendJson(res, 200, { results });
    }

    // Ultra-fast touch/swipe via minitouch (fallback to adb input)
    if (pathname === '/api/sync/input' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const { targets = [], type } = body;
      if (!Array.isArray(targets) || targets.length === 0) {
        return sendJson(res, 400, { error: 'No target devices' });
      }

      const results = await Promise.all(
        targets.map(async (serial) => {
          try {
            if (type === 'tap') {
              const mt = getMinitouch(serial);
              const usedMt = await mt.tap(Number(body.xNorm), Number(body.yNorm));
              if (!usedMt) {
                const meta = await getDeviceMeta(serial);
                const x = Math.round(Math.max(0, Math.min(1, Number(body.xNorm))) * meta.width);
                const y = Math.round(Math.max(0, Math.min(1, Number(body.yNorm))) * meta.height);
                await runAdb(['-s', serial, 'shell', 'input', 'tap', String(x), String(y)], 10000);
              }
              return { serial, ok: true, output: usedMt ? 'tap (minitouch)' : 'tap (adb)' };
            }
            if (type === 'swipe') {
              const mt = getMinitouch(serial);
              const dur = Math.max(50, Math.min(2500, Math.round(Number(body.duration || 180))));
              const usedMt = await mt.swipe(
                Number(body.xNorm),
                Number(body.yNorm),
                Number(body.x2Norm),
                Number(body.y2Norm),
                dur
              );
              if (!usedMt) {
                const meta = await getDeviceMeta(serial);
                const x1 = Math.round(Math.max(0, Math.min(1, Number(body.xNorm))) * meta.width);
                const y1 = Math.round(Math.max(0, Math.min(1, Number(body.yNorm))) * meta.height);
                const x2 = Math.round(Math.max(0, Math.min(1, Number(body.x2Norm))) * meta.width);
                const y2 = Math.round(Math.max(0, Math.min(1, Number(body.y2Norm))) * meta.height);
                await runAdb(
                  ['-s', serial, 'shell', 'input', 'swipe', String(x1), String(y1), String(x2), String(y2), String(dur)],
                  10000
                );
              }
              return { serial, ok: true, output: usedMt ? 'swipe (minitouch)' : 'swipe (adb)' };
            }
            if (type === 'keyevent') {
              await runAdb(['-s', serial, 'shell', 'input', 'keyevent', String(body.keycode)], 10000);
              return { serial, ok: true, output: `key ${body.keycode}` };
            }
            if (type === 'text') {
              const out = await executeActionOnDevice(serial, 'text', { text: body.text });
              return { serial, ok: true, output: out || 'text sent' };
            }
            throw new Error(`Unknown sync input type: ${type}`);
          } catch (err) {
            return { serial, ok: false, error: err.message };
          }
        })
      );
      return sendJson(res, 200, { type, results });
    }

    if (pathname.startsWith('/screenshots/')) {
      const safe = path.basename(pathname.slice('/screenshots/'.length));
      return serveStaticFile(res, path.join(SCREENSHOTS_DIR, safe));
    }

    if (pathname.startsWith('/fonts/')) {
      const safe = path.basename(pathname.slice('/fonts/'.length));
      return serveStaticFile(res, path.join(FONTS_DIR, safe));
    }

    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const resolved = path.resolve(PUBLIC_DIR, rel);
    if (!resolved.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    serveStaticFile(res, resolved);
  } catch (err) {
    sendJson(res, 500, { error: err.message || 'Internal Server Error' });
  }
});

// WebSocket Upgrade for Zero-Latency Screen Streaming (/ws/screen/:serial)
server.on('upgrade', (req, socket) => {
  try {
    const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    if (!parsedUrl.pathname.startsWith('/ws/screen/')) {
      socket.destroy();
      return;
    }
    const serial = decodeURIComponent(parsedUrl.pathname.slice('/ws/screen/'.length));
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = crypto
      .createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    socket.setNoDelay(true);
    getBroadcaster(serial).addWsClient(socket);
  } catch {
    socket.destroy();
  }
});

async function gracefulShutdown() {
  console.log('\nStopping Android Farm Studio...');
  for (const b of deviceStreams.values()) b.stop();
  if (activeProxySerials.size > 0) {
    console.log(`Clearing USB proxy on ${activeProxySerials.size} device(s)...`);
    await Promise.all(Array.from(activeProxySerials).map((s) => clearDeviceProxy(s)));
  }
  process.exit(0);
}

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log('');
    console.log('==============================================================');
    console.log(`  Android Farm Studio is ALREADY running on port ${PORT}!`);
    console.log(`  Opening http://127.0.0.1:${PORT}/ ...`);
    console.log('==============================================================');
    if (IS_SEA || process.argv.includes('--open')) {
      spawn('cmd', ['/c', 'start', '', `http://127.0.0.1:${PORT}/`], { windowsHide: true, detached: true });
    }
    console.log('  Press Enter to close this window...');
    process.stdin.resume();
    process.stdin.once('data', () => process.exit(0));
  } else {
    console.error('Server error:', err.message);
    process.stdin.resume();
    process.stdin.once('data', () => process.exit(1));
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('==============================================================');
  console.log('  Android Farm Studio v1.1.2  |  Copyright (c) 2026 dordar');
  console.log('==============================================================');
  console.log(`  Web Dashboard : http://127.0.0.1:${PORT}/`);
  console.log(`  HTTP Proxy    : 127.0.0.1:${PROXY_PORT} (PC Internet & VPN)`);
  console.log(`  SOCKS5 Proxy  : 127.0.0.1:${SOCKS_PORT} (Telegram & SOCKS5)`);
  console.log(`  ADB Binary    : ${ADB}`);
  console.log('--------------------------------------------------------------');
  console.log('  Keep this window open while using Android Farm Studio.');
  console.log('  Press Ctrl+C or close this window to stop the server.');
  console.log('==============================================================');
  console.log('');
  runAdb(['start-server'], 8000).catch(() => {});
  if (IS_SEA || process.argv.includes('--open')) {
    spawn('cmd', ['/c', 'start', '', `http://127.0.0.1:${PORT}/`], { windowsHide: true, detached: true });
  }
});
