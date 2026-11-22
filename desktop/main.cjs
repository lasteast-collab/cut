// Lasteast Cut — desktop shell (Windows · macOS · Linux)
const { app, BrowserWindow, protocol, net, shell, Menu, dialog, session } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');

protocol.registerSchemesAsPrivileged([{ scheme: 'lcut', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport,PlatformHEVCEncoderSupport');
app.commandLine.appendSwitch('ignore-gpu-blocklist');

const APP_DIR = path.join(__dirname, 'app');
let win;
function create() {
  win = new BrowserWindow({
    width: 1600, height: 960, minWidth: 1100, minHeight: 680, backgroundColor: '#07060b', title: 'Lasteast Cut',
    icon: path.join(__dirname, 'app', 'img', 'logo512.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  win.loadURL('lcut://app/index.html');
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('lcut://')) return { action: 'allow' };
    shell.openExternal(url); return { action: 'deny' };
  });
  // Ask where to save every export / project file
  session.defaultSession.on('will-download', (_e, item) => {
    const p = dialog.showSaveDialogSync(win, { defaultPath: item.getFilename() });
    if (p) item.setSavePath(p); else item.cancel();
  });
}
app.whenReady().then(() => {
  protocol.handle('lcut', (req) => {
    const u = new URL(req.url);
    const file = path.normalize(path.join(APP_DIR, decodeURIComponent(u.pathname)));
    if (!file.startsWith(APP_DIR)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'fileMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Lasteast Cut on GitHub', click: () => shell.openExternal('https://github.com/lasteast-collab/cut') }, { label: 'Online version', click: () => shell.openExternal('https://lasteast-cut.netlify.app') }] },
  ]));
  create();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) create(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
