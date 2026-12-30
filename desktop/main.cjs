const { app, BrowserWindow, ipcMain, session, shell, systemPreferences } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const WEB_DIR = path.join(__dirname, 'web');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.ico': 'image/x-icon',
};

let staticServer = null;
let mainWindow = null;
let voiceProc = null;
let ttsProc = null;

// Single-instance lock so sahchess://auth-done deep links always bring the existing window to front
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient('sahchess', process.execPath, [path.resolve(process.argv[1])]);
  }
} else {
  app.setAsDefaultProtocolClient('sahchess');
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (process.platform === 'darwin') {
    app.focus({ steal: true });
  }
}

app.on('second-instance', () => {
  focusMainWindow();
});

app.on('open-url', (event) => {
  event.preventDefault();
  focusMainWindow();
});

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const safeRel = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
      let filePath = path.join(WEB_DIR, safeRel === '/' ? 'index.html' : safeRel);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(WEB_DIR, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.wasm' ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      fs.createReadStream(filePath).pipe(res);
    });

    server.on('error', reject);
    // Bind to localhost (matching Firebase authorized domain) instead of 127.0.0.1
    server.listen(0, 'localhost', () => {
      const addr = server.address();
      resolve({ server, url: `http://localhost:${addr.port}` });
    });
  });
}

function getMacSpeechHelperPath() {
  const candidates = [
    path.join(process.resourcesPath || '', 'bin', 'sah-mac-speech'),
    path.join(__dirname, 'bin', 'sah-mac-speech'),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function stopVoiceProcess() {
  if (voiceProc) {
    try {
      voiceProc.kill('SIGTERM');
    } catch {
      // ignore
    }
    voiceProc = null;
  }
}

function stopTtsProcess() {
  if (ttsProc) {
    try {
      ttsProc.kill('SIGTERM');
    } catch {
      // ignore
    }
    ttsProc = null;
  }
}

function startWindowsSpeechProcess(locale) {
  // Continuous Windows SAPI System.Speech.Recognition chess command listener
  const psScript = `
Add-Type -AssemblyName System.Speech
$ErrorActionPreference = 'Stop'
try {
  $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine
  $files = @('a','b','c','d','e','f','g','h','alpha','bravo','charlie','delta','echo','foxtrot','golf','hotel')
  $ranks = @('1','2','3','4','5','6','7','8','one','two','three','four','five','six','seven','eight')
  $pieces = @('knight','bishop','rook','queen','king','pawn')
  $squares = New-Object System.Collections.ArrayList
  foreach ($f in @('a','b','c','d','e','f','g','h')) {
    foreach ($r in @('1','2','3','4','5','6','7','8')) {
      [void]$squares.Add("$f $r")
    }
  }
  $sqChoices = New-Object System.Speech.Recognition.Choices ([string[]]$squares.ToArray([string]))
  $pieceChoices = New-Object System.Speech.Recognition.Choices $pieces
  $toChoices = New-Object System.Speech.Recognition.Choices @('to','')

  $gbCoord = New-Object System.Speech.Recognition.GrammarBuilder
  $gbCoord.Append($sqChoices)
  $gbCoord.Append($toChoices)
  $gbCoord.Append($sqChoices)

  $gbPiece = New-Object System.Speech.Recognition.GrammarBuilder
  $gbPiece.Append($pieceChoices)
  $gbPiece.Append($sqChoices)

  $cmdChoices = New-Object System.Speech.Recognition.Choices @(
    'castle kingside','castle queenside','short castle','long castle','castle',
    'undo','takeback','read board','read pieces','repeat','last move','resign',
    'stop listening','voice off','mic off','turn off voice'
  )
  $gbCmd = New-Object System.Speech.Recognition.GrammarBuilder $cmdChoices

  $all = New-Object System.Speech.Recognition.Choices @($gbCoord, $gbPiece, $gbCmd)
  $rec.LoadGrammar((New-Object System.Speech.Recognition.Grammar $all))
  $rec.SetInputToDefaultAudioDevice()
  Write-Output '{"state":"listening"}'
  [Console]::Out.Flush()
  while ($true) {
    $res = $rec.Recognize([TimeSpan]::FromSeconds(4))
    if ($null -ne $res -and $res.Confidence -ge 0.35 -and -not [string]::IsNullOrWhiteSpace($res.Text)) {
      $escaped = $res.Text.Replace('\\','\\\\').Replace('"','\\"')
      Write-Output "{\\"transcripts\\":[\\"$escaped\\"]}"
      [Console]::Out.Flush()
    }
  }
} catch {
  $msg = $_.Exception.Message.Replace('\\','\\\\').Replace('"','\\"')
  Write-Output "{\\"error\\":\\"$msg\\",\\"fatal\\":true}"
  [Console]::Out.Flush()
  exit 1
}
`;
  const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, SAH_LOCALE: locale || 'en-US' },
  });
  return proc;
}

function attachVoiceProcessStreams(proc) {
  let buf = '';
  proc.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !mainWindow || mainWindow.isDestroyed()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.transcripts) {
          mainWindow.webContents.send('sah:voiceResult', { transcripts: msg.transcripts });
        } else if (msg.state) {
          mainWindow.webContents.send('sah:voiceState', { state: msg.state });
        } else if (msg.error) {
          mainWindow.webContents.send('sah:voiceError', { error: msg.error, fatal: Boolean(msg.fatal) });
        }
      } catch {
        // ignore non-JSON log lines
      }
    }
  });

  proc.on('exit', () => {
    if (voiceProc === proc) {
      voiceProc = null;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('sah:voiceState', { state: 'ended' });
      }
    }
  });
}

function registerIpc() {
  ipcMain.handle('sah:openExternal', async (_evt, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
  });

  ipcMain.handle('sah:focusApp', async () => {
    focusMainWindow();
  });

  ipcMain.handle('sah:hasNativeVoice', async () => {
    if (process.platform === 'darwin') {
      return Boolean(getMacSpeechHelperPath());
    }
    if (process.platform === 'win32') {
      return true;
    }
    return false;
  });

  ipcMain.handle('sah:startVoice', async (_evt, locale) => {
    stopVoiceProcess();
    if (process.platform === 'darwin') {
      try {
        const micStatus = systemPreferences.getMediaAccessStatus('microphone');
        if (micStatus === 'not-determined') {
          const granted = await systemPreferences.askForMediaAccess('microphone');
          if (!granted) {
            return {
              ok: false,
              error: 'Microphone permission denied. Enable Microphone for GrandSquare Chess in System Settings > Privacy & Security.',
            };
          }
        } else if (micStatus === 'denied' || micStatus === 'restricted') {
          return {
            ok: false,
            error: 'Microphone permission denied. Enable Microphone for GrandSquare Chess in System Settings > Privacy & Security.',
          };
        }
      } catch {
        // ignore if unsupported
      }

      const helper = getMacSpeechHelperPath();
      if (!helper) {
        return {
          ok: false,
          error: 'macOS native speech helper missing in this build. Please reinstall the latest Sah macOS DMG.',
        };
      }
      const proc = spawn(helper, ['--locale', String(locale || 'en-US')], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      voiceProc = proc;
      attachVoiceProcessStreams(proc);
      return { ok: true };
    }

    if (process.platform === 'win32') {
      const proc = startWindowsSpeechProcess(String(locale || 'en-US'));
      voiceProc = proc;
      attachVoiceProcessStreams(proc);
      return { ok: true };
    }

    return { ok: false, error: 'Native desktop speech recognition is not available on this OS.' };
  });

  ipcMain.handle('sah:stopVoice', async () => {
    stopVoiceProcess();
  });

  ipcMain.handle('sah:speak', async (_evt, payload) => {
    const text = String(payload?.text || '').trim();
    const rate = Number(payload?.rate || 0.9);
    if (!text) return;
    stopTtsProcess();

    if (process.platform === 'darwin') {
      const wpm = Math.max(110, Math.min(240, Math.round(175 * rate)));
      await new Promise((resolve) => {
        const proc = spawn('/usr/bin/say', ['-r', String(wpm), text]);
        ttsProc = proc;
        proc.on('close', () => {
          if (ttsProc === proc) ttsProc = null;
          resolve();
        });
        proc.on('error', () => {
          if (ttsProc === proc) ttsProc = null;
          resolve();
        });
      });
    } else if (process.platform === 'win32') {
      const sapiRate = Math.max(-5, Math.min(5, Math.round((rate - 1) * 6)));
      const escaped = text.replace(/'/g, "''");
      await new Promise((resolve) => {
        const proc = spawn(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Rate = ${sapiRate}; $s.Speak('${escaped}')`,
          ],
          { windowsHide: true }
        );
        ttsProc = proc;
        proc.on('close', () => {
          if (ttsProc === proc) ttsProc = null;
          resolve();
        });
        proc.on('error', () => {
          if (ttsProc === proc) ttsProc = null;
          resolve();
        });
      });
    }
  });

  ipcMain.handle('sah:stopSpeaking', async () => {
    stopTtsProcess();
  });
}

async function createWindow() {
  const started = await startStaticServer();
  staticServer = started.server;

  // Grant microphone & media permissions for voice control
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === 'media' || permission === 'audioCapture' || permission === 'microphone') {
      callback(true);
      return;
    }
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    if (permission === 'media' || permission === 'audioCapture' || permission === 'microphone') {
      return true;
    }
    return false;
  });

  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 420,
    minHeight: 680,
    title: 'GrandSquare Chess',
    backgroundColor: '#080c11',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow = win;

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.on('closed', () => {
    stopVoiceProcess();
    stopTtsProcess();
    if (mainWindow === win) mainWindow = null;
  });

  await win.loadURL(started.url);
}

app.whenReady().then(() => {
  registerIpc();
  return createWindow();
});

app.on('before-quit', () => {
  stopVoiceProcess();
  stopTtsProcess();
  if (staticServer) staticServer.close();
});

app.on('window-all-closed', () => {
  stopVoiceProcess();
  stopTtsProcess();
  if (staticServer) staticServer.close();
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
  else focusMainWindow();
});
