const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const resources = path.join(process.argv[2], 'resources');
const speech = path.join(resources, 'speech');
const sherpa = require(path.join(resources, 'app/node_modules/sherpa-onnx-node'));
const recognizer = new sherpa.OfflineRecognizer({
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: { senseVoice: { model: path.join(speech, 'model.int8.onnx'), language: 'auto', useInverseTextNormalization: 1 },
    tokens: path.join(speech, 'tokens.txt'), numThreads: 2, provider: 'cpu', debug: 0 },
});
const vad = new sherpa.Vad({ sileroVad: { model: path.join(speech, 'silero_vad.onnx'), threshold: .5,
  minSilenceDuration: .5, minSpeechDuration: .25, maxSpeechDuration: 30, windowSize: 512 },
  sampleRate: 16000, numThreads: 2, provider: 'cpu', debug: 0 }, 32);
const silence = new Float32Array(16000);
for (let offset = 0; offset < silence.length; offset += 512) vad.acceptWaveform(silence.subarray(offset, offset + 512));
vad.flush();
assert.ok(vad.isEmpty());
assert.ok(recognizer);
fs.writeFileSync(path.join(process.argv[3], 'engine-proof.json'), JSON.stringify({ nativeRuntime: true, recognizer: true, vad: true }, null, 2));
