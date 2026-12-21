package expo.modules.scrcpybridge.adb

import expo.modules.kotlin.exception.CodedException
import java.io.Closeable
import java.io.File
import java.io.InputStream
import java.io.OutputStream

data class PairingEndpoint(val host: String, val port: Int)

data class AdbEndpoint(val host: String, val port: Int)

data class TargetInfo(val model: String)

class ScrcpyBridgeException(
  code: String,
  message: String
) : CodedException(code, message, null)

interface AdbSocketStream : Closeable {
  val input: InputStream
  val output: OutputStream
}

interface ShellSession : Closeable {
  val stdout: InputStream
  val stderr: InputStream
  suspend fun awaitStarted()
  suspend fun awaitExit(): Int
}

interface AdbHost {
  suspend fun pair(endpoint: PairingEndpoint, code: String)
  suspend fun connect(endpoint: AdbEndpoint): TargetConnection
}

interface TargetConnection : Closeable {
  suspend fun shell(command: String): ShellSession
  suspend fun push(localFile: File, remotePath: String)
  suspend fun openLocalAbstractSocket(name: String): AdbSocketStream
  suspend fun getTargetInfo(): TargetInfo
}

internal fun validateEndpoint(host: String, port: Int) {
  if (host.isBlank()) {
    throw ScrcpyBridgeException("INVALID_ENDPOINT", "Informe o endereço IP do aparelho Android.")
  }
  if (port !in 1..65535) {
    throw ScrcpyBridgeException("INVALID_ENDPOINT", "A porta deve estar entre 1 e 65535.")
  }
}
