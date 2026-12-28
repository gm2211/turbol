/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.turbulence

import java.nio.file.Path
import java.time.Instant
import scala.collection.immutable.SortedMap

/**
 * Where [[TurbulenceDataUpdater]] gets what it downloads: NOAA's NOMADS and AWC's WAFS images in production, a
 * stand-in in tests, so the updater's picking, publishing and caching can be exercised without the network.
 */
trait TurbulenceFeeds {
  def gtgnFiles(): Seq[GtgnFile] = NomadsClient.latestGtgnFiles()
  def downloadGtgn(file: GtgnFile, destination: Path): Unit = Http.download(file.url, destination): Unit
  def gtgCycle(): Option[GtgCycle] = NomadsClient.latestCompleteGtgCycle()
  def fetchGtgLevels(cycle: GtgCycle, forecastHour: Int, levelsFt: Set[Int], destination: Path): Int =
    NomadsClient.fetchGtgLevels(cycle, forecastHour, levelsFt, destination)
  def gfsCycle(lastHour: Int): Option[GfsCycle] = NomadsClient.latestCompleteGfsCycle(lastHour)
  def fetchGfsHour(cycle: GfsCycle, forecastHour: Int, destination: Path): Unit =
    NomadsClient.fetchGfsHour(cycle, forecastHour, GfsTurbulence.pressureLevelsHpa, destination): Unit
  def wafs(
    valid: Instant,
    latestCycle: Instant,
    throttle: Throttle,
    decoding: AnyRef
  ): Option[(Instant, Vector[Array[Byte]])] = Wafs.fetch(valid, latestCycle, throttle, decoding)
  def decodeGfs(
    file: Path,
    outputDir: Path,
    wafs: Option[Vector[Array[Byte]]],
    throttle: Throttle
  ): SortedMap[Int, EdrLayer] = GfsTurbulence.decodeToLayers(file, outputDir, wafs, throttle)
}

object TurbulenceFeeds {
  object Noaa extends TurbulenceFeeds
}

/** How often each source is checked. */
final case class PollIntervals(
  nowcast: scala.concurrent.duration.FiniteDuration = scala.concurrent.duration.DurationInt(1).minute,
  forecast: scala.concurrent.duration.FiniteDuration = scala.concurrent.duration.DurationInt(3).minutes,
  global: scala.concurrent.duration.FiniteDuration = scala.concurrent.duration.DurationInt(10).minutes
)
