package com.l12.quicknote

import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeNotNull
import org.junit.Test
import org.junit.runner.RunWith

/**
 * What only a phone or an emulator can show: its keystore, keyboard and
 * graphics. The rest is tested faster without one, in `src/test`.
 */
@RunWith(AndroidJUnit4::class)
class DeviceTest {
  private val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
  private val arguments = InstrumentationRegistry.getArguments()

  private fun find(what: BySelector): UiObject2 = checkNotNull(device.wait(Until.findObject(what), 10_000)) { "Not on the screen: $what" }
  private fun tag(tag: String) = find(By.res(tag))

  private fun shoot(name: String) {
    device.waitForIdle()
    Thread.sleep(700)
    val folder = arguments.getString("additionalTestOutputDir") ?: return
    device.takeScreenshot(File(folder, "$name.png"))
  }

  private fun start() {
    val context = ApplicationProvider.getApplicationContext<QuicknoteApp>()
    context.startActivity(
      Intent(context, MainActivity::class.java).putExtra(MainActivity.DEMO, true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK),
    )
    tag("settings")
  }

  @Test
  fun theAccessKeyIsKeptSealed() {
    val folder = File(ApplicationProvider.getApplicationContext<QuicknoteApp>().cacheDir, "keys").apply { mkdirs() }
    DeviceKeyStore(folder).setKey("a-key-for-this-test-0123456789")
    assertEquals("a-key-for-this-test-0123456789", DeviceKeyStore(folder).key())
    assertTrue(File(folder, "access-key").readText().startsWith("sealed:"))
    DeviceKeyStore(folder).setKey(null)
    assertNull(DeviceKeyStore(folder).key())
  }

  @Test
  fun writeAndSync() {
    start()
    shoot("01 Home")
    tag("note-Weekend in the hills").click()
    tag("note-menu")
    shoot("02 Note")
    find(By.textContains("Two nights")).click()
    tag("done")
    shoot("03 Writing")
    device.executeShellCommand("input text Hello")
    tag("done").click()
    find(By.textContains("Hello"))
    tag("back").click()
    tag("settings").click()
    shoot("04 Settings")

    val url = arguments.getString("server")
    assumeNotNull(url)
    tag("settings-SYNC").click()
    tag("server-url").text = url!!
    tag("server-key").text = arguments.getString("key")!!
    tag("connect").click()
    tag("upload-vault").click()
    find(By.textContains("Synced"))
    shoot("05 Synced")
  }
}
