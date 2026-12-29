const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  const handler = (_evt, payload) => {
    try {
      cb(payload);
    } catch {
      // ignore renderer callback errors
    }
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

contextBridge.exposeInMainWorld('sahDesktop', {
  isDesktop: true,
  platform: process.platform,
  openExternal: (url) => ipcRenderer.invoke('sah:openExternal', url),
  focusApp: () => ipcRenderer.invoke('sah:focusApp'),
  hasNativeVoice: () => ipcRenderer.invoke('sah:hasNativeVoice'),
  startVoice: (locale) => ipcRenderer.invoke('sah:startVoice', locale),
  stopVoice: () => ipcRenderer.invoke('sah:stopVoice'),
  onVoiceResult: (cb) => subscribe('sah:voiceResult', cb),
  onVoiceError: (cb) => subscribe('sah:voiceError', cb),
  onVoiceState: (cb) => subscribe('sah:voiceState', cb),
  speak: (text, locale, rate) => ipcRenderer.invoke('sah:speak', { text, locale, rate }),
  stopSpeaking: () => ipcRenderer.invoke('sah:stopSpeaking'),
});
