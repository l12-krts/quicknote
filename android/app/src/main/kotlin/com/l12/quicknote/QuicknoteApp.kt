package com.l12.quicknote

import android.app.Application
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.View
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class QuicknoteApp : Application() {
  private var model: AppModel? = null

  override fun onCreate() {
    super.onCreate()
    ru.noties.jlatexmath.JLatexMathAndroid.init(this)
  }

  /** Only on the main thread. */
  fun model(isDemo: Boolean = false): AppModel = model ?: AppModel.start(this, isDemo).also { model = it }
}

val Context.quicknote get() = applicationContext as QuicknoteApp

class MainActivity : ComponentActivity() {
  private lateinit var app: AppModel

  override fun onCreate(state: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(state)
    app = quicknote.model(isDemo = BuildConfig.DEBUG && intent.getBooleanExtra(DEMO, false))
    setContent { RootView(app) }
    // Before Android 9 a window gives the focus to the first field it finds, which would open the search.
    if (Build.VERSION.SDK_INT < 28) findViewById<View>(android.R.id.content).run {
      isFocusableInTouchMode = true
      requestFocus()
    }
  }

  override fun onStart() {
    super.onStart()
    app.cameToFront()
  }

  override fun onStop() {
    super.onStop()
    app.scope.launch { app.wentToBackground() }
    if (!app.isDemo) SyncWorker.schedule(this, app.syncSettings.isEnabled && app.syncSettings.links.isNotEmpty())
  }

  companion object {
    /** Starts with the same made-up notes each time, in debug builds. */
    const val DEMO = "demo"
  }
}

/** Finishes a sync the app left behind, and looks at the server now and then. */
class SyncWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
  override suspend fun doWork(): Result = withContext(Dispatchers.Main) {
    try {
      applicationContext.quicknote.model().syncInBackground()
      Result.success()
    } catch (error: Exception) {
      Log.w(TAG, "Sync in the background", error)
      Result.retry()
    }
  }

  companion object {
    fun schedule(context: Context, isOn: Boolean) {
      val work = runCatching { WorkManager.getInstance(context) }.getOrNull() ?: return
      if (!isOn) {
        work.cancelUniqueWork("sync")
        return
      }
      val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
      work.enqueueUniqueWork("finish-sync", ExistingWorkPolicy.REPLACE, OneTimeWorkRequestBuilder<SyncWorker>().setConstraints(online).build())
      work.enqueueUniquePeriodicWork(
        "sync", ExistingPeriodicWorkPolicy.KEEP, PeriodicWorkRequestBuilder<SyncWorker>(30, TimeUnit.MINUTES).setConstraints(online).build(),
      )
    }
  }
}
