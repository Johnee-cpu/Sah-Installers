import Foundation
import Speech
import AVFoundation

func emitJSON(_ dict: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
       let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout)
    }
}

var localeArg = "en-US"
let args = CommandLine.arguments
if let idx = args.firstIndex(of: "--locale"), idx + 1 < args.count {
    localeArg = args[idx + 1]
}

final class MacSpeechRunner {
    private let audioEngine = AVAudioEngine()
    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var lastTranscript = ""
    private var emittedPrefixLength = 0
    private var flushTimer: DispatchSourceTimer?
    private let queue = DispatchQueue(label: "run.cloud.sahchess.speech")

    init(localeIdentifier: String) {
        if let exact = SFSpeechRecognizer(locale: Locale(identifier: localeIdentifier)), exact.isAvailable {
            self.recognizer = exact
        } else if localeIdentifier.lowercased().hasPrefix("sr"),
                  let hr = SFSpeechRecognizer(locale: Locale(identifier: "hr-HR")), hr.isAvailable {
            self.recognizer = hr
        } else {
            self.recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US")) ?? SFSpeechRecognizer()
        }
    }

    func start() {
        SFSpeechRecognizer.requestAuthorization { [weak self] authStatus in
            guard let self = self else { return }
            switch authStatus {
            case .authorized:
                AVCaptureDevice.requestAccess(for: .audio) { granted in
                    if granted {
                        DispatchQueue.main.async {
                            self.beginRecognitionLoop()
                        }
                    } else {
                        emitJSON(["error": "Microphone access denied. Enable Microphone for GrandSquare Chess in System Settings > Privacy & Security.", "fatal": true])
                        exit(1)
                    }
                }
            case .denied, .restricted:
                emitJSON(["error": "Speech Recognition access denied. Enable Speech Recognition for GrandSquare Chess in System Settings > Privacy & Security.", "fatal": true])
                exit(1)
            default:
                emitJSON(["error": "Speech Recognition not authorized.", "fatal": true])
                exit(1)
            }
        }
    }

    private func beginRecognitionLoop() {
        guard let recognizer = self.recognizer, recognizer.isAvailable else {
            emitJSON(["error": "macOS Speech Recognizer is temporarily unavailable.", "fatal": false])
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak self] in
                self?.beginRecognitionLoop()
            }
            return
        }

        stopCurrentTask()
        lastTranscript = ""
        emittedPrefixLength = 0

        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        if #available(macOS 13.0, *) {
            req.addsPunctuation = false
        }
        self.request = req

        let inputNode = audioEngine.inputNode
        let format = inputNode.outputFormat(forBus: 0)
        inputNode.removeTap(onBus: 0)
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            self?.request?.append(buffer)
        }

        audioEngine.prepare()
        do {
            try audioEngine.start()
        } catch {
            emitJSON(["error": "Could not start macOS microphone: \(error.localizedDescription)", "fatal": true])
            exit(1)
        }

        emitJSON(["state": "listening"])

        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            guard let self = self else { return }
            if let result = result {
                let full = result.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                if result.isFinal {
                    self.cancelFlushTimer()
                    let delta = self.extractDelta(full)
                    if !delta.isEmpty {
                        var alts = [delta]
                        for tr in result.transcriptions.prefix(4) {
                            let s = self.extractDelta(tr.formattedString.trimmingCharacters(in: .whitespacesAndNewlines))
                            if !s.isEmpty && !alts.contains(s) {
                                alts.append(s)
                            }
                        }
                        emitJSON(["transcripts": alts])
                    }
                    self.emittedPrefixLength = full.count
                    self.restartShortly()
                    return
                } else if !full.isEmpty && full != self.lastTranscript {
                    self.lastTranscript = full
                    self.schedulePhraseFlush(full)
                }
            }
            if error != nil {
                self.cancelFlushTimer()
                self.restartShortly()
            }
        }
    }

    private func extractDelta(_ full: String) -> String {
        if emittedPrefixLength > 0 && full.count > emittedPrefixLength {
            let idx = full.index(full.startIndex, offsetBy: emittedPrefixLength)
            return String(full[idx...]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return full
    }

    private func schedulePhraseFlush(_ snapshot: String) {
        cancelFlushTimer()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + .milliseconds(900))
        timer.setEventHandler { [weak self] in
            guard let self = self else { return }
            let delta = self.extractDelta(snapshot)
            if !delta.isEmpty {
                emitJSON(["transcripts": [delta]])
                self.emittedPrefixLength = snapshot.count
            }
            // Restart recognition buffer cleanly after each spoken phrase so phrases never accumulate
            DispatchQueue.main.async {
                self.restartShortly()
            }
        }
        flushTimer = timer
        timer.resume()
    }

    private func cancelFlushTimer() {
        flushTimer?.cancel()
        flushTimer = nil
    }

    private func stopCurrentTask() {
        cancelFlushTimer()
        task?.cancel()
        task = nil
        request?.endAudio()
        request = nil
        if audioEngine.isRunning {
            audioEngine.stop()
        }
        audioEngine.inputNode.removeTap(onBus: 0)
    }

    private func restartShortly() {
        stopCurrentTask()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            self?.beginRecognitionLoop()
        }
    }
}

signal(SIGTERM) { _ in exit(0) }
signal(SIGINT) { _ in exit(0) }

let runner = MacSpeechRunner(localeIdentifier: localeArg)
runner.start()
RunLoop.main.run()
