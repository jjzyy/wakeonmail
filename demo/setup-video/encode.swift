// Turns recorded frames into an MP4 with Apple's encoder. Usage: swift encode.swift frames.tsv out.mp4
import AVFoundation
import AppKit
let a = CommandLine.arguments
let rows = try! String(contentsOfFile: a[1], encoding: .utf8).split(separator: "\n").map { $0.split(separator: "\t") }
let url = URL(fileURLWithPath: a[2]); try? FileManager.default.removeItem(at: url)
let w = 1920, h = 1080, fps = 30.0
let writer = try! AVAssetWriter(outputURL: url, fileType: .mp4)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: w, AVVideoHeightKey: h, AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 3_000_000]])
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: w, kCVPixelBufferHeightKey as String: h])
writer.add(input); writer.startWriting(); writer.startSession(atSourceTime: .zero)
let start = Double(rows[0][0])!, end = Double(rows.last![0])! + 3
var i = 0, loaded = -1; var img: CGImage!
for n in 0..<Int((end - start) * fps) {
  autoreleasepool {
    let t = start + Double(n) / fps
    while i + 1 < rows.count && Double(rows[i + 1][0])! <= t { i += 1 }
    if i != loaded { img = NSImage(contentsOfFile: String(rows[i][1]))!.cgImage(forProposedRect: nil, context: nil, hints: nil)!; loaded = i }
    while !input.isReadyForMoreMediaData { usleep(2000) }
    var pb: CVPixelBuffer?; CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &pb)
    CVPixelBufferLockBaseAddress(pb!, [])
    let c = CGContext(data: CVPixelBufferGetBaseAddress(pb!), width: w, height: h, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(pb!), space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
    c.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
    CVPixelBufferUnlockBaseAddress(pb!, [])
    if !adaptor.append(pb!, withPresentationTime: CMTime(value: CMTimeValue(n), timescale: 30)) { print("append failed", writer.error as Any); exit(1) }
  }
}
input.markAsFinished()
let done = DispatchSemaphore(value: 0); writer.finishWriting { done.signal() }; done.wait()
print(writer.status == .completed ? "ok \(Int(end - start))s" : "failed \(String(describing: writer.error))")
