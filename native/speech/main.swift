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
var recognizer: SFSpeechRecognizer?
var request: SFSpeechAudioBufferRecognitionRequest?
var task: SFSpeechRecognitionTask?
var generation = 0  // jede Erkennungsaufgabe zählt hoch; Rückrufe alter Aufgaben werden ignoriert
let lock = NSLock()
var committed = ""  // abgeschlossene Äußerungen (die Erkennung beginnt nach Pausen neu)
var current = ""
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

/// Wörter ohne Satzzeichen und Groß-/Kleinschreibung – die Erkennung ändert beides beim Nachbessern.
func words(_ s: String) -> [String] {
  s.lowercased()
    .components(separatedBy: CharacterSet.alphanumerics.inverted)
    .filter { !$0.isEmpty }
}

/// Neue Äußerung statt Nachbesserung: nach einer Pause liefert die Erkennung nur noch den neuen Satz. Zeitstempel
/// helfen dabei nicht (in Zwischenergebnissen meist 0), also am Text: kürzer als bisher und anderer Anfang.
func isNewUtterance(previous: String, next: String) -> Bool {
  let a = words(previous)
  let b = words(next)
  if a.isEmpty || b.isEmpty { return false }
  if b.count >= a.count { return false }
  var same = 0
  while same < b.count && a[same] == b[same] { same += 1 }
  // Kein gemeinsamer Anfang, oder vom neuen Text passt höchstens das erste Wort zufällig („und …“).
  return same == 0 || (same == 1 && b.count >= 3 && a.count >= 3)
}

/// Bisherigen Zwischenstand festhalten (vor einer neuen Äußerung oder einer neuen Erkennungsaufgabe).
func commitCurrent() {
  if !current.isEmpty {
    committed = [committed, current].filter { !$0.isEmpty }.joined(separator: " ")
    current = ""
  }
}

func stopAudio() {
  engine.stop()
  engine.inputNode.removeTap(onBus: 0)
  lock.lock()
  let r = request
  lock.unlock()
  r?.endAudio()
}

/// Neue Erkennungsaufgabe auf dem laufenden Mikrofon. Apple beendet eine Aufgabe nach langer Stille oder etwa einer
/// Minute von selbst – ohne Neustart ginge alles danach Gesagte verloren.
func startTask() {
  guard let recognizer else { return }
  let req = SFSpeechAudioBufferRecognitionRequest()
  req.shouldReportPartialResults = true
  if recognizer.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
  if #available(macOS 13, *) { req.addsPunctuation = true }
  lock.lock()
  generation += 1
  let gen = generation
  request = req
  lock.unlock()

  task = recognizer.recognitionTask(with: req) { result, error in
    lock.lock()
    let stale = gen != generation
    lock.unlock()
    if stale { return }
    if let r = result {
      let text = r.bestTranscription.formattedString
      lock.lock()
      if isNewUtterance(previous: current, next: text) { commitCurrent() }
      current = text
      if r.isFinal { commitCurrent() }
      lock.unlock()
      emit(["type": "partial", "text": fullText()])
      if r.isFinal {
        if stopping { finish() }
        DispatchQueue.main.async { if !stopping { startTask() } }
        return
      }
    }
    if let e = error {
      if stopping { finish() }
      let ns = e as NSError
      // 1110 = nichts erkannt (Stille), 216/301 = Aufgabe beendet bzw. abgebrochen: weiterhören statt aufhören.
      if ns.code == 1110 || ns.code == 216 || ns.code == 301 {
        lock.lock()
        commitCurrent()
        lock.unlock()
        DispatchQueue.main.async { if !stopping { startTask() } }
        return
      }
      fail("recognition", e.localizedDescription)
    }
  }
}

func start() {
  guard let rec = SFSpeechRecognizer(locale: Locale(identifier: localeId)) ?? SFSpeechRecognizer()
  else { fail("unsupported", "Keine Spracherkennung für \(localeId)") }
  guard rec.isAvailable else { fail("unavailable", "Spracherkennung gerade nicht verfügbar") }
  recognizer = rec

  let input = engine.inputNode
  let format = input.outputFormat(forBus: 0)
  guard format.sampleRate > 0, format.channelCount > 0 else { fail("no-input", "Kein Mikrofon gefunden") }
  input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
    lock.lock()
    let r = request
    lock.unlock()
    r?.append(buffer)
  }
  engine.prepare()
  do { try engine.start() } catch { fail("audio", error.localizedDescription) }

  startTask()
  emit(["type": "ready", "locale": rec.locale.identifier, "onDevice": rec.supportsOnDeviceRecognition])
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
