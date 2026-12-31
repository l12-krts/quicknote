import ImageIO
import UIKit

/// Pictures at the size they are shown, decoded off the main thread.
actor ImageLoader {
  static let shared = ImageLoader()

  private let cache: NSCache<NSString, UIImage> = {
    let cache = NSCache<NSString, UIImage>()
    cache.totalCostLimit = 96 * 1024 * 1024
    return cache
  }()
  private var loading: [String: Task<UIImage?, Never>] = [:]

  /// `width` in points.
  func image(_ url: URL, width: CGFloat, scale: CGFloat = 3) async -> UIImage? {
    let modified = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate?.timeIntervalSince1970 ?? 0
    let pixels = Int(max(1, width * scale))
    let key = "\(url.path)|\(modified)|\(pixels)"
    if let image = cache.object(forKey: key as NSString) { return image }
    if let task = loading[key] { return await task.value }
    let task = Task { await Self.decode(url, pixels: pixels) }
    loading[key] = task
    let image = await task.value
    loading[key] = nil
    if let image { cache.setObject(image, forKey: key as NSString, cost: Int(image.size.width * image.size.height * image.scale * image.scale * 4)) }
    return image
  }

  @concurrent private static func decode(_ url: URL, pixels: Int) async -> UIImage? {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: pixels * 2,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
  }

  /// A picture's size without decoding it.
  nonisolated static func size(_ url: URL) -> CGSize? {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
      let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = info[kCGImagePropertyPixelWidth] as? CGFloat, let height = info[kCGImagePropertyPixelHeight] as? CGFloat, width > 0, height > 0
    else { return nil }
    let isTurned = (info[kCGImagePropertyOrientation] as? UInt32).map { $0 >= 5 } ?? false
    return isTurned ? CGSize(width: height, height: width) : CGSize(width: width, height: height)
  }
}
