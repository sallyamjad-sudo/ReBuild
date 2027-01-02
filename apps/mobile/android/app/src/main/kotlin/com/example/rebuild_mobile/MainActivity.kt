package com.rebuild.mobile

import android.Manifest
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.embedding.android.FlutterActivity
import io.flutter.plugin.common.MethodChannel
import java.security.KeyStore
import java.util.concurrent.atomic.AtomicBoolean
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class MainActivity : FlutterActivity() {
    private val channelName = "com.rebuild.mobile/session"
    private val locationChannelName = "com.rebuild.mobile/location"
    private val preferencesName = "rebuild_secure_session"
    private val valueName = "encrypted_session"
    private val keyAlias = "rebuild_session_v1"
    private val locationPermissionRequest = 4711
    private var pendingLocationResult: MethodChannel.Result? = null
    private var lastReturnedLocationTime = 0L

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, channelName)
            .setMethodCallHandler { call, result ->
                try {
                    when (call.method) {
                        "read" -> result.success(readSession())
                        "write" -> {
                            val value = call.arguments as? String
                                ?: throw IllegalArgumentException("Session value is required")
                            writeSession(value)
                            result.success(null)
                        }
                        "clear" -> {
                            getSharedPreferences(preferencesName, MODE_PRIVATE).edit()
                                .remove(valueName).apply()
                            result.success(null)
                        }
                        else -> result.notImplemented()
                    }
                } catch (error: Exception) {
                    result.error("secure_session_error", "Secure session storage failed", null)
                }
            }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, locationChannelName)
            .setMethodCallHandler { call, result ->
                if (call.method != "currentPosition") {
                    result.notImplemented()
                } else {
                    requestCurrentPosition(result)
                }
            }
    }

    private fun requestCurrentPosition(result: MethodChannel.Result) {
        if (pendingLocationResult != null) {
            result.error("location_busy", "A location request is already running", null)
            return
        }
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            pendingLocationResult = result
            requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION), locationPermissionRequest)
            return
        }
        readCurrentPosition(result)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != locationPermissionRequest) return
        val result = pendingLocationResult ?: return
        pendingLocationResult = null
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            readCurrentPosition(result)
        } else {
            result.error("location_permission_denied", "Precise location permission is required to share a GPS fix", null)
        }
    }

    private fun readCurrentPosition(result: MethodChannel.Result) {
        val manager = getSystemService(LOCATION_SERVICE) as LocationManager
        val provider = LocationManager.GPS_PROVIDER
        if (!manager.isProviderEnabled(provider)) {
            result.error("location_disabled", "Enable device location before sharing a GPS fix", null)
            return
        }
        val finished = AtomicBoolean(false)
        val handler = Handler(Looper.getMainLooper())
        lateinit var timeout: Runnable
        val listener = object : LocationListener {
            override fun onLocationChanged(location: Location) {
                val now = System.currentTimeMillis()
                if (location.time <= lastReturnedLocationTime ||
                    location.time < now - 45_000L ||
                    location.time > now + 5_000L
                ) return
                if (!finished.compareAndSet(false, true)) return
                lastReturnedLocationTime = location.time
                handler.removeCallbacks(timeout)
                manager.removeUpdates(this)
                result.success(locationPayload(location))
            }

            override fun onProviderEnabled(provider: String) = Unit

            override fun onProviderDisabled(provider: String) {
                if (!finished.compareAndSet(false, true)) return
                handler.removeCallbacks(timeout)
                manager.removeUpdates(this)
                result.error("location_disabled", "Device GPS was disabled", null)
            }
        }
        timeout = Runnable {
            if (finished.compareAndSet(false, true)) {
                manager.removeUpdates(listener)
                result.error("location_timeout", "No current GPS fix was available", null)
            }
        }
        handler.postDelayed(timeout, 15_000)
        try {
            manager.requestLocationUpdates(provider, 0L, 0f, listener, Looper.getMainLooper())
        } catch (error: SecurityException) {
            if (finished.compareAndSet(false, true)) {
                handler.removeCallbacks(timeout)
                result.error("location_permission_denied", "Precise location permission is required to share a GPS fix", null)
            }
        }
    }

    private fun locationPayload(location: Location) = mapOf(
        "latitude" to location.latitude,
        "longitude" to location.longitude,
        "accuracyMeters" to location.accuracy.toDouble(),
        "observedAt" to location.time,
    )

    private fun sessionKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = store.getKey(keyAlias, null) as? SecretKey
        if (existing != null) return existing
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                keyAlias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build(),
        )
        return generator.generateKey()
    }

    private fun writeSession(value: String) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, sessionKey())
        val encrypted = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        val packed = cipher.iv + encrypted
        getSharedPreferences(preferencesName, MODE_PRIVATE).edit()
            .putString(valueName, Base64.encodeToString(packed, Base64.NO_WRAP)).apply()
    }

    private fun readSession(): String? {
        val encoded = getSharedPreferences(preferencesName, MODE_PRIVATE)
            .getString(valueName, null) ?: return null
        val packed = Base64.decode(encoded, Base64.NO_WRAP)
        if (packed.size <= 12) throw IllegalStateException("Stored session is invalid")
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, sessionKey(), GCMParameterSpec(128, packed.copyOfRange(0, 12)))
        return cipher.doFinal(packed.copyOfRange(12, packed.size)).toString(Charsets.UTF_8)
    }
}
