// WebKit has no recorded microphone: the page's own is replaced by one that plays a recording once it is opened. The real
// one, and macOS's question about it, are left for a person to try.

/** The script for the page. `sound` is a Buffer of 16-bit samples, mono, 24 kHz. */
export const recorded = (sound) => `(() => {
  const bytes = Uint8Array.from(atob("${sound.toString("base64")}"), (one) => one.charCodeAt(0));
  const samples = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
  // Held on to: WebKit drops an object nothing holds, and with it what was put on it. The real microphone would then be used.
  window.recordedDevices = navigator.mediaDevices;
  window.recordedDevices.getUserMedia = async () => {
    const context = new AudioContext({ sampleRate: 24000 });
    const buffer = context.createBuffer(1, samples.length, 24000);
    const channel = buffer.getChannelData(0);
    for (let index = 0; index < samples.length; index += 1) channel[index] = samples[index] / 32768;
    const source = context.createBufferSource();
    source.buffer = buffer;
    const out = context.createMediaStreamDestination();
    source.connect(out);
    source.start();
    return out.stream;
  };
  localStorage.setItem("microphone-allowed", "yes");
  return true;
})()`;
