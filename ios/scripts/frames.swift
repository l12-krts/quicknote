// swift frames.swift <video> <second> <picture.png>: 2.4 seconds of a video, side
// by side in one picture, from the first movement after that second.
import AVFoundation
import ImageIO
import UniformTypeIdentifiers

let arguments = CommandLine.arguments
guard arguments.count == 4, let start = Double(arguments[2]) else { fatalError("frames.swift <video> <second> <picture.png>") }
let (columns, rows, step, width) = (10, 4, 0.06, 210)

let generator = AVAssetImageGenerator(asset: AVURLAsset(url: URL(fileURLWithPath: arguments[1])))
generator.requestedTimeToleranceBefore = CMTime(value: 1, timescale: 60)
generator.requestedTimeToleranceAfter = .zero
generator.maximumSize = CGSize(width: width, height: 0)

/// The picture as few gray dots, to see whether anything moved.
func dots(_ image: CGImage) -> [UInt8] {
  let (width, height) = (52, 112)
  var out = [UInt8](repeating: 0, count: width * height)
  out.withUnsafeMutableBytes { bytes in
    let context = CGContext(
      data: bytes.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)!
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
  }
  return out
}

// How long a test takes to tap differs, so the pictures start just before the
// screen starts to move.
var frames: [CGImage] = []
var still: [UInt8]?
var hasMoved = false
for index in 0..<200 where frames.count < columns * rows {
  let time = CMTime(seconds: start + Double(index) * step, preferredTimescale: 600)
  guard let (image, _) = try? await generator.image(at: time) else { continue }
  frames.append(image)
  if hasMoved { continue }
  let now = dots(image)
  if let still {
    let change = zip(still, now).reduce(0) { $0 + abs(Int($1.0) - Int($1.1)) }
    hasMoved = Double(change) / Double(now.count) > 1.5
  } else {
    still = now
  }
  if !hasMoved, frames.count > 3 { frames.removeFirst() }
}
if !hasMoved { print("Nothing moved") }
guard let first = frames.first else { fatalError("No frames at \(start)") }
let height = first.height
let sheet = CGContext(
  data: nil, width: columns * (first.width + 6), height: rows * (height + 6), bitsPerComponent: 8, bytesPerRow: 0,
  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
sheet.setFillColor(CGColor(red: 0.8, green: 0.2, blue: 0.3, alpha: 1))
sheet.fill(CGRect(x: 0, y: 0, width: sheet.width, height: sheet.height))
for (index, frame) in frames.enumerated() {
  let (row, column) = (index / columns, index % columns)
  sheet.draw(frame, in: CGRect(x: column * (first.width + 6), y: (rows - 1 - row) * (height + 6), width: first.width, height: height))
}
let file = CGImageDestinationCreateWithURL(URL(fileURLWithPath: arguments[3]) as CFURL, UTType.png.identifier as CFString, 1, nil)!
CGImageDestinationAddImage(file, sheet.makeImage()!, nil)
CGImageDestinationFinalize(file)
print("\(frames.count) frames from \(start) s")
