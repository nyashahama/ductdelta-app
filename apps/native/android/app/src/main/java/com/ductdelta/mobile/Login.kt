package com.ductdelta.mobile

fun loginCode(input:String) = input.filter { it in '0'..'9' }.take(6)

// Distinct server deadlines survive switching to mail, but never go to disk.
class LoginLimits {
    private val until = mutableMapOf<Pair<String,Boolean>,Long>()
    fun pause(email:String,verifying:Boolean,seconds:Int,now:Long) {
        until.entries.removeAll { it.value <= now }
        val id = email.trim().lowercase() to verifying
        until[id] = maxOf(until[id] ?: 0, now + seconds)
    }
    fun remaining(email:String,verifying:Boolean,now:Long):Int {
        val id = email.trim().lowercase() to verifying
        return ((until[id] ?: 0) - now).coerceIn(0,Int.MAX_VALUE.toLong()).toInt()
    }
}
