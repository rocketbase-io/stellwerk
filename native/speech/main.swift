// stellwerk-speech: Diktat mit Apples Spracherkennung (auf dem Gerät, wenn die Sprache es kann).
// Aufruf: stellwerk-speech --locale de-DE
// stdout: eine JSON-Zeile je Ereignis – {"type":"ready"}, {"type":"partial","text":…}, {"type":"final","text":…},
//         {"type":"error","code":…,"message":…}. Danach endet der Prozess.
// stdin:  "stop" = Aufnahme beenden und das Ergebnis liefern; Ende von stdin = abbrechen.
import AVFoundation
import Foundation
import Speech

setvbuf(stdout, nil, _IOLBF, 0)

func emit(_ obj: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: obj),
    let line = String(data: data, encoding: .utf8)
  else { return }
  print(line)
  fflush(stdout)
}

func fail(_ code: String, _ message: String) -> Never {
  emit(["type": "error", "code": code, "message": message])
  exit(1)
}

var localeId = Locale.current.identifier
let args = CommandLine.arguments
if let i = args.firstIndex(of: "--locale"), i + 1 < args.count { localeId = args[i + 1] }

let engine = AVAudioEngine()
let request = SFSpeechAudioBufferRecognitionRequest()
var task: SFSpeechRecognitionTask?
let lock = NSLock()
var committed = ""  // abgeschlossene Äußerungen (die Erkennung beginnt nach Pausen teils neu)
var current = ""
var currentStart: TimeInterval = -1
var stopping = false

func fullText() -> String {
  lock.lock()
  defer { lock.unlock() }
  return [committed, current].filter { !$0.isEmpty }.joined(separator: " ")
}

func finish() -> Never {
  emit(["type": "final", "text": fullText()])
  exit(0)
}

func stopAudio() {
  engine.stop()
  engine.inputNode.removeTap(onBus: 0)
  request.endAudio()
}

func start() {
  guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId)) ?? SFSpeechRecognizer()
  else { fail("unsupported", "Keine Spracherkennung für \(localeId)") }
  guard recognizer.isAvailable else { fail("unavailable", "Spracherkennung gerade nicht verfügbar") }

  request.shouldReportPartialResults = true
  if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
  if #available(macOS 13, *) { request.addsPunctuation = true }

  let input = engine.inputNode
  let format = input.outputFormat(forBus: 0)
  guard format.sampleRate > 0, format.channelCount > 0 else { fail("no-input", "Kein Mikrofon gefunden") }
  input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
  engine.prepare()
  do { try engine.start() } catch { fail("audio", error.localizedDescription) }

  task = recognizer.recognitionTask(with: request) { result, error in
    if let r = result {
      let text = r.bestTranscription.formattedString
      let start = r.bestTranscription.segments.first?.timestamp ?? 0
      lock.lock()
      // Neue Äußerung (Anfang deutlich später als bisher): das Bisherige festhalten statt es zu verlieren.
      if !current.isEmpty && currentStart >= 0 && start > currentStart + 0.3 && !text.hasPrefix(current) {
        committed = [committed, current].filter { !$0.isEmpty }.joined(separator: " ")
      }
      current = text
      currentStart = start
      lock.unlock()
      if r.isFinal && stopping { finish() }
      emit(["type": "partial", "text": fullText()])
    }
    if let e = error {
      if stopping { finish() }
      let ns = e as NSError
      // 1110 = nichts erkannt (Stille) – kein Fehler, einfach leer weitermachen.
      if ns.code == 1110 { return }
      fail("recognition", e.localizedDescription)
    }
  }
  emit(["type": "ready", "locale": recognizer.locale.identifier, "onDevice": request.requiresOnDeviceRecognition])
}

// stdin: „stop“ = fertig, EOF = abbrechen.
Thread.detachNewThread {
  while let line = readLine() {
    if line.trimmingCharacters(in: .whitespaces) == "stop" {
      DispatchQueue.main.async {
        stopping = true
        stopAudio()
        // Liefert die Erkennung kein Endergebnis, nach kurzer Zeit mit dem Stand von eben aufhören.
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { finish() }
      }
    }
  }
  exit(0)
}

AVCaptureDevice.requestAccess(for: .audio) { micOk in
  guard micOk else { fail("mic-denied", "Kein Zugriff aufs Mikrofon") }
  SFSpeechRecognizer.requestAuthorization { status in
    DispatchQueue.main.async {
      switch status {
      case .authorized: start()
      case .denied, .restricted: fail("speech-denied", "Keine Erlaubnis für die Spracherkennung")
      default: fail("speech-denied", "Spracherkennung nicht freigegeben")
      }
    }
  }
}

dispatchMain()
