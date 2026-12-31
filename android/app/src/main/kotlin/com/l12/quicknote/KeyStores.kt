package com.l12.quicknote

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import com.l12.quicknote.core.SyncKeyStore
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The server's access key, encrypted with a key that never leaves the phone's
 * keystore. On the few phones whose keystore doesn't work it's a plain file that
 * only this app can read.
 */
class DeviceKeyStore(folder: File) : SyncKeyStore {
  private val file = File(folder, "access-key")

  private fun secret(): SecretKey {
    val store = KeyStore.getInstance(STORE).apply { load(null) }
    (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).run {
      init(
        KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build(),
      )
      generateKey()
    }
  }

  override fun key(): String? {
    if (!file.exists()) return null
    val (kind, value) = file.readText().split(':', limit = 2).also { if (it.size < 2) return null }
    val bytes = Base64.decode(value, Base64.NO_WRAP)
    if (kind == "plain") return String(bytes)
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.DECRYPT_MODE, secret(), GCMParameterSpec(128, bytes, 0, IV))
    return String(cipher.doFinal(bytes, IV, bytes.size - IV))
  }

  override fun setKey(key: String?) {
    if (key == null) {
      if (file.exists() && !file.delete()) error("Couldn’t delete the access key")
      return
    }
    val saved = try {
      val cipher = Cipher.getInstance(CIPHER)
      cipher.init(Cipher.ENCRYPT_MODE, secret())
      "sealed:" + Base64.encodeToString(cipher.iv + cipher.doFinal(key.toByteArray()), Base64.NO_WRAP)
    } catch (error: Exception) {
      Log.w(TAG, "The keystore doesn’t work here", error)
      "plain:" + Base64.encodeToString(key.toByteArray(), Base64.NO_WRAP)
    }
    val next = File(file.path + ".new")
    next.writeText(saved)
    if (!next.renameTo(file)) error("Couldn’t save the access key")
  }

  private companion object {
    const val STORE = "AndroidKeyStore"
    const val ALIAS = "sync-access-key"
    const val CIPHER = "AES/GCM/NoPadding"
    const val IV = 12
  }
}

/** For the demo notes. */
class MemoryKeyStore : SyncKeyStore {
  private var saved: String? = null
  override fun key() = saved
  override fun setKey(key: String?) {
    saved = key
  }
}
