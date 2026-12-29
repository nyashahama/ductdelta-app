import Foundation

let photoEdge = 2048

func photoScale(_ width: Double, _ height: Double) -> Double {
    guard width > 0, height > 0 else { return 0 }
    return min(1, Double(photoEdge) / max(width, height))
}

// The unused space around a fitted photo is already centered. Only overhang
// from the zoomed image can scroll. Swap the axes for the vertical limit.
func photoPanLimit(_ width: Double, _ height: Double, _ viewWidth: Double, _ viewHeight: Double, _ zoom: Double)
    -> Double
{
    guard width > 0, height > 0, viewWidth > 0, viewHeight > 0, zoom > 1 else { return 0 }
    let fit = min(viewWidth / width, viewHeight / height)
    return max(0, (width * fit * zoom - viewWidth) / 2)
}
