// What a widget can show from the user's Windows PC, which does the reading itself (windows/src/system.js). The clock needs no PC.
// main: what a widget shows when no field is chosen. every: seconds between readings.
export const SYSTEM = {
  cpu: { main: 'percent', every: 2 },
  memory: { main: 'usedPercent', every: 5 },
  gpu: { main: 'percent', every: 5 },
  disk: { main: 'C.usedPercent', every: 60 },
  network: { main: 'downMbps', every: 5 },
  battery: { main: 'percent', every: 60 },
  uptime: { main: 'hours', every: 60 },
  clock: { main: 'time', every: 1, read: () => {
    const now = new Date();
    return { time: now.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' }), seconds: now.toLocaleTimeString('sv-SE'), date: now.toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long' }) };
  } },
};
