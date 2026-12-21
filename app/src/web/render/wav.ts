// The header of a 32-bit float WAV file (WAVE_FORMAT_IEEE_FLOAT), written before the samples
// when their count is known in advance: stems of the web export (ADR 0067).

const FLOAT = 3;

/** RIFF header, "fmt " chunk (18 bytes, as non-PCM formats need) and "fact" chunk. */
export function wavHeader(frames: number, channels: number, rate: number): ArrayBuffer {
  const bytes = frames * channels * 4;
  const buffer = new ArrayBuffer(58);
  const view = new DataView(buffer);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 50 + bytes, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 18, true);
  view.setUint16(20, FLOAT, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * channels * 4, true);
  view.setUint16(32, channels * 4, true);
  view.setUint16(34, 32, true);
  view.setUint16(36, 0, true);
  text(38, "fact");
  view.setUint32(42, 4, true);
  view.setUint32(46, frames, true);
  text(50, "data");
  view.setUint32(54, bytes, true);
  return buffer;
}
