package com.ductdelta.mobile

const val photoEdge = 2048

fun photoScale(width: Int, height: Int): Float {
    if (width <= 0 || height <= 0) return 0f
    return minOf(1f, photoEdge.toFloat() / maxOf(width, height))
}

// BitmapFactory rounds to powers of two. Bound the intermediate allocation
// before rotation, then apply the final size and orientation in one pass.
fun imageSample(width: Int, height: Int): Int {
    var sample = 1
    while (maxOf(width, height).toLong() > 3072L * sample) sample *= 2
    return sample
}

fun photoPanLimit(width: Int, height: Int, viewWidth: Int, viewHeight: Int, zoom: Float): Float {
    if (minOf(width, height) <= 0 || minOf(viewWidth, viewHeight) <= 0 || zoom <= 1f) return 0f
    val fit = minOf(viewWidth.toDouble() / width, viewHeight.toDouble() / height)
    return maxOf(0.0, (width * fit * zoom - viewWidth) / 2.0).toFloat()
}
