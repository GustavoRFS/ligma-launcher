package expo.modules.scrcpybridge.adb

import android.content.Context
import com.flyfishxu.kadb.Kadb
import com.flyfishxu.kadb.cert.KadbCert
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.TimeoutException

class KadbHost(context: Context) : AdbHost {
  private val appContext = context.applicationContext

  init {
    synchronized(identityLock) {
      if (!identityConfigured) {
        val identityDirectory = File(appContext.filesDir, "adb").apply { mkdirs() }
        if (!identityDirectory.isDirectory) {
          throw ScrcpyBridgeException("IDENTITY_STORE_FAILED", "Não foi possível preparar o armazenamento privado da identidade ADB.")
        }
        val certificateFile = File(identityDirectory, "adb-cert.pem")
        val privateKeyFile = File(identityDirectory, "adbkey")
        if (certificateFile.isFile && privateKeyFile.isFile) {
          // Kadb 1.3 exposes identity import/export through KadbCert.get/set.
          // The serialized private key remains inside this app-private directory.
          KadbCert.set(certificateFile.readBytes(), privateKeyFile.readBytes())
        } else {
          val (certificate, privateKey) = KadbCert.get()
          writeAtomically(certificateFile, certificate)
          writeAtomically(privateKeyFile, privateKey)
        }
        identityConfigured = true
      }
    }
  }

  override suspend fun pair(endpoint: PairingEndpoint, code: String) {
    validateEndpoint(endpoint.host, endpoint.port)
    if (code.length != 6 || code.any { it !in '0'..'9' }) {
      throw ScrcpyBridgeException("PAIRING_REJECTED", "O código deve conter os seis dígitos exibidos em Depuração sem fio.")
    }

    try {
      Kadb.pair(endpoint.host.trim(), endpoint.port, code)
    } catch (error: CancellationException) {
      throw error
    } catch (error: Throwable) {
      when {
        error.hasCause<SocketTimeoutException>() || error.hasCause<TimeoutException>() ->
          throw ScrcpyBridgeException("PAIRING_TIMEOUT", "O pareamento expirou. Gere um novo código e tente novamente.")

        error.hasCause<UnknownHostException>() || error.hasCause<ConnectException>() ||
          error.hasCause<NoRouteToHostException>() || error.hasCause<SocketException>() ->
          throw ScrcpyBridgeException("TARGET_UNREACHABLE", "Aparelho inacessível. Confira o IP, a porta de pareamento e a mesma rede Wi-Fi.")

        else ->
          // Kadb reports an invalid/expired Wireless debugging code as a protocol or TLS error.
          // Keep its raw message out of the JS error so it can never echo the transient code.
          throw ScrcpyBridgeException("PAIRING_REJECTED", "Pareamento recusado. Confira o código atual e a porta de pareamento.")
      }
    }
  }

  override suspend fun connect(endpoint: AdbEndpoint): TargetConnection {
    validateEndpoint(endpoint.host, endpoint.port)
    val adb = try {
      withContext(Dispatchers.IO) {
        Kadb.create(
          endpoint.host.trim(),
          endpoint.port,
          connectTimeout = ADB_CONNECT_TIMEOUT_MS,
          socketTimeout = ADB_SOCKET_TIMEOUT_MS
        )
      }
    } catch (error: Throwable) {
      if (error is CancellationException) throw error
      throw mapConnectionError(error)
    }

    val connection = KadbTargetConnection(adb)
    try {
      connection.getTargetInfo()
      return connection
    } catch (error: Throwable) {
      connection.close()
      if (error is CancellationException) throw error
      throw mapConnectionError(error)
    }
  }

  private fun mapConnectionError(error: Throwable): ScrcpyBridgeException = when {
    error.hasCause<SocketTimeoutException>() || error.hasCause<TimeoutException>() ->
      ScrcpyBridgeException("TARGET_UNREACHABLE", "Aparelho inacessível. Confira o IP, a porta de conexão e a rede Wi-Fi.")

    error.hasCause<UnknownHostException>() || error.hasCause<ConnectException>() ||
      error.hasCause<NoRouteToHostException>() ->
      ScrcpyBridgeException("TARGET_UNREACHABLE", "Aparelho inacessível. Confira o IP, a porta de conexão e a rede Wi-Fi.")

    else ->
      ScrcpyBridgeException("ADB_CONNECT_FAILED", "Falha na conexão ADB. Use a porta de conexão de Depuração sem fio, diferente da porta de pareamento.")
  }

  private inline fun <reified T : Throwable> Throwable.hasCause(): Boolean {
    var current: Throwable? = this
    while (current != null) {
      if (current is T) return true
      current = current.cause
    }
    return false
  }

  private fun writeAtomically(target: File, value: ByteArray) {
    val temporary = File(target.parentFile, "${target.name}.tmp")
    try {
      FileOutputStream(temporary).use { output ->
        output.write(value)
        output.fd.sync()
      }
      if (!temporary.renameTo(target)) {
        throw ScrcpyBridgeException("IDENTITY_STORE_FAILED", "Não foi possível salvar a identidade ADB no armazenamento privado do app.")
      }
    } finally {
      temporary.delete()
    }
  }

  private companion object {
    const val ADB_CONNECT_TIMEOUT_MS = 8_000
    const val ADB_SOCKET_TIMEOUT_MS = 15_000
    val identityLock = Any()
    var identityConfigured = false
  }
}
