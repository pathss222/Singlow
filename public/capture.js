// Capture one short, mono sample. Only PCM goes to the server, never video.
export async function sample(source, signal, onStart) {
  if (!navigator.mediaDevices?.getUserMedia)
    throw Error('마이크를 사용할 수 있는 브라우저에서 링크를 직접 열어 주세요.')
  const ctx = new AudioContext()
  let stream, processor
  function stop() {
    stream?.getTracks().forEach((t) => t.stop())
    processor?.disconnect()
    if (ctx.state !== 'closed') ctx.close().catch(() => {})
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    const ready = ctx.resume()
    stream = await (source === 'tab'
      ? navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: { suppressLocalAudioPlayback: false },
          systemAudio: 'include',
          selfBrowserSurface: 'exclude',
          preferCurrentTab: false,
        })
      : navigator.mediaDevices.getUserMedia({
          audio: { autoGainControl: false, noiseSuppression: false, echoCancellation: false },
        }))
    signal.throwIfAborted()
    await ready
    const track = stream.getAudioTracks()[0]
    if (!track) throw Error('소리가 공유되지 않았어요. 브라우저 탭을 고르고 오디오 공유를 켜 주세요.')
    onStart()
    const src = ctx.createMediaStreamSource(stream)
    const seconds = 5
    const buffer = new Float32Array(ctx.sampleRate * seconds)
    let length = 0,
      start
    processor = ctx.createScriptProcessor(4096, 1, 1)
    await new Promise((resolve, reject) => {
      const cancel = () => reject(Error('인식이 중단됐어요.'))
      const timer = setTimeout(cancel, 14000)
      signal.addEventListener('abort', cancel, { once: true })
      track.onended = cancel
      processor.onaudioprocess = (e) => {
        if (length >= buffer.length) return
        let input = e.inputBuffer.getChannelData(0)
        if (!length) start = performance.now() - (input.length / ctx.sampleRate) * 1000
        buffer.set(input.subarray(0, buffer.length - length), length)
        length += input.length

        if (length >= buffer.length) {
          clearTimeout(timer)
          track.onended = null
          resolve()
        }
      }
      src.connect(processor)
      processor.connect(ctx.destination)
    })
    const offline = new OfflineAudioContext(1, 16000 * seconds, 16000)
    const copy = offline.createBuffer(1, buffer.length, ctx.sampleRate)
    copy.copyToChannel(buffer, 0)
    const node = offline.createBufferSource()
    node.buffer = copy
    node.connect(offline.destination)
    node.start()
    const floats = (await offline.startRendering()).getChannelData(0)
    const pcm = Int16Array.from(floats, (x) => Math.max(-1, Math.min(x, 1)) * 32767)
    if (!pcm.some((x) => Math.abs(x) > 55))
      throw Error('소리가 너무 작아요. 음량을 높여 다시 시도해 주세요.')
    return { pcm, start }
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
  }
}
