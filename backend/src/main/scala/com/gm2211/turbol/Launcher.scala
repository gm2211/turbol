/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol

import cats.effect.unsafe.IORuntime
import cats.effect.{ExitCode, IO, IOApp, Resource}
import cats.syntax.foldable.*
import com.gm2211.logging.BackendLogging
import com.gm2211.reactive.Refreshable
import com.gm2211.turbol.background.KeepAwake
import com.gm2211.turbol.config.ConfigWatcher
import com.gm2211.turbol.config.install.InstallConfig
import com.gm2211.turbol.config.runtime.RuntimeConfig
import com.gm2211.turbol.config.secrets.AppSecrets
import com.gm2211.turbol.modules.*
import com.gm2211.turbol.turbulence.{NowcastHandoff, TurbulenceDataUpdater}
import com.gm2211.turbol.util.{ConfigSerialization, MoreExecutors, OptionUtils, TryUtils}

import java.nio.file.{Path, Paths}
import scala.concurrent.duration.*
import scala.io.Source

object Launcher extends IOApp with ConfigSerialization with OptionUtils with TryUtils with BackendLogging {
  private val defaultPlainConfDir = "/etc/conf/plain"
  private val defaultSecretsDir = "/etc/conf/secrets"

  override def run(args: List[String]): IO[ExitCode] = {
    val installConfigPath: Path =
      readPathFromEnv("INSTALL_CONFIG_OVERRIDES_PATH")
        .getOrElse(Paths.get(s"$defaultPlainConfDir/install.yml"))
    val appSecretsPath: Path = readPathFromEnv("APP_SECRETS_PATH")
      .getOrElse(Paths.get(s"$defaultSecretsDir/install-secrets.yml"))
    val runtimeConfigPath: Path =
      readPathFromEnv("RUNTIME_CONFIG_OVERRIDES_PATH")
        .getOrElse(Paths.get(s"$defaultPlainConfDir/runtime.yml"))

    val install: InstallConfig = Source
      .fromFile(installConfigPath.toFile)
      .fromYaml[InstallConfig]
      .getOrThrow(e => new IllegalArgumentException(s"Cannot read install config at $installConfigPath\n", e))
    val appSecrets: Refreshable[AppSecrets] =
      ConfigWatcher.watchConfig(appSecretsPath)(using IORuntime.global)
    val runtime: Refreshable[RuntimeConfig] =
      ConfigWatcher.watchConfig(runtimeConfigPath)(using IORuntime.global)

    val configModule: ConfigModule = ConfigModule(install, runtime, appSecrets)
    val envModule: EnvironmentModule = EnvironmentModule()
    val storageModule = StorageModule(configModule, envModule)
    val servicesModule = ServicesModule(storageModule)
    // Reads TURBOL_EDR_MODEL now, so an unusable model stops the start-up here instead of being found on first use.
    servicesModule.turbulenceStore.model.foreach(m =>
      log.warn("LOCAL PREVIEW: drawing EDR through a model", safe("name", m.name), safe("trainedAt", m.trainedAt))
    )
    val appModule: AppModule = AppModule(
      backgroundJobsModule = BackgroundJobsModule(storageModule, servicesModule),
      configModule = configModule,
      endpointsModule = EndpointsModule(servicesModule, configModule),
      servicesModule = servicesModule,
      storageModule = storageModule
    )
    val appServer = AppServer.createServer(appModule)

    appModule.storageModule.txnManager.awaitInitialized()

    // On a deploy, take the nowcast over from the instance still serving the public URL before this one starts
    // answering (and Render switches traffic to it), so the map never goes without turbulence (see NowcastHandoff).
    val takeOverNowcast: IO[Unit] =
      KeepAwake.publicUrl.traverse_(url =>
        IO.interruptible(NowcastHandoff.fetch(url, TurbulenceDataUpdater.defaultDataDir))
          .timeoutTo(90.seconds, IO(log.warn("Nowcast handoff timed out")))
          .void
      )

    // Then render the tiles and 3D volume the map opens on before answering, rather than while the first visitors
    // wait: on a tenth of a CPU and a cold JVM, their tiles took up to 17 s.
    val loadData = IO.blocking(appModule.backgroundJobsModule.turbulenceDataUpdater.loadCached())

    Resource.eval(takeOverNowcast >> loadData).flatMap(_ => appServer)
      .use(_ =>
        for {
          _ <- appModule
            .backgroundJobsModule
            .turbulenceDataUpdater
            .runForever(MoreExecutors.fixed("turbulence-data", 1).executionContext)
            .start
          _ <- KeepAwake.fromEnv.traverse_(_.runForever(MoreExecutors.fixed("keep-awake", 1).executionContext).start)
          _ <-
            appModule.backgroundJobsModule.airportDataUpdater.runForever(MoreExecutors.fixed("bg", 1).executionContext)
          _ <- IO.never
        } yield ()
      )
      .as(ExitCode.Success)
  }
  private def readPathFromEnv(envVarName: String): Option[Path] = {
    val maybePath = sys.env.get(envVarName)
    maybePath.map(Paths.get(_))
  }
}
