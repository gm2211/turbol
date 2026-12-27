/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.turbulence

import com.gm2211.turbol.util.BaseTest

import java.nio.file.{Files, Path, Paths}
import java.time.temporal.ChronoUnit
import java.time.{Instant, LocalDate}
import java.util.concurrent.{ConcurrentLinkedQueue, CountDownLatch, TimeUnit}
import scala.collection.immutable.SortedMap
import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

class TurbulenceDataUpdaterTest extends BaseTest {
  private val t0 = Instant.parse("2026-10-12T00:00:00Z")

  private def withDataDir[A](body: Path => A): A = {
    val dir = Files.createTempDirectory("updater-test")
    try body(dir)
    finally TurbulenceDataUpdater.deleteRecursively(dir)
  }

  private def gtgn(minutes: Int): GtgnFile =
    GtgnFile(s"gtgn-$minutes", t0.plus(minutes.toLong, ChronoUnit.MINUTES))

  private val gtgCycle = GtgCycle("https://example.invalid/", "00", t0)
  private val gfsCycle = GfsCycle(LocalDate.of(2026, 10, 12), "00")

  /** Feeds that offer nothing until a test says otherwise, and record what was asked for. */
  private class StubFeeds extends TurbulenceFeeds {
    val asked = ConcurrentLinkedQueue[String]()
    def askedFor(what: String): Int = asked.asScala.count(_.startsWith(what))

    @volatile var nowcasts: Seq[GtgnFile] = Seq.empty
    /** Levels in each GTGN file, by URL; a file not named here holds all 51. */
    @volatile var nowcastLevels: Map[String, Seq[Int]] = Map.empty
    @volatile var forecast: Option[GtgCycle] = None
    @volatile var gfs: Option[GfsCycle] = None
    /** Forecast hours that fail to download, once each. */
    val failingHours = java.util.concurrent.ConcurrentHashMap.newKeySet[Int]()

    override def gtgnFiles(): Seq[GtgnFile] = { asked.add("gtgn-list"): Unit; nowcasts }
    override def downloadGtgn(file: GtgnFile, destination: Path): Unit = {
      asked.add(s"gtgn ${file.url}"): Unit
      GribFixtures.write(destination, nowcastLevels.getOrElse(file.url, GribFixtures.allLevelsFt))
    }
    override def gtgCycle(): Option[GtgCycle] = { asked.add("gtg-list"): Unit; forecast }
    override def fetchGtgLevels(cycle: GtgCycle, forecastHour: Int, levelsFt: Set[Int], destination: Path): Int = {
      asked.add(s"gtg hour $forecastHour"): Unit
      if (failingHours.remove(forecastHour)) throw RuntimeException("connection reset")
      GribFixtures.write(destination, levelsFt.toSeq.sorted)
      levelsFt.size
    }
    override def gfsCycle(lastHour: Int): Option[GfsCycle] = { asked.add(s"gfs-list $lastHour"): Unit; gfs }
    override def fetchGfsHour(cycle: GfsCycle, forecastHour: Int, destination: Path): Unit = {
      asked.add(s"gfs hour $forecastHour"): Unit
      if (failingHours.remove(forecastHour)) throw RuntimeException("connection reset")
    }
    override def wafs(
      valid: Instant,
      latestCycle: Instant,
      throttle: Throttle,
      decoding: AnyRef
    ): Option[(Instant, Vector[Array[Byte]])] = None
    override def decodeGfs(
      file: Path,
      outputDir: Path,
      wafs: Option[Vector[Array[Byte]]],
      throttle: Throttle
    ): SortedMap[Int, EdrLayer] = {
      Files.createDirectories(outputDir)
      val layer = outputDir.resolve("35000.u8")
      Files.write(layer, Array.fill(GlobalGrid.nx * GlobalGrid.ny)(EdrLayer.encode(0.2f))): Unit
      SortedMap(35000 -> GribDecoder.mapLayer(layer, 35000))
    }
  }

  private def updater(
    store: TurbulenceStore,
    dir: Path,
    feeds: TurbulenceFeeds,
    switch: Option[String] = None,
    onNewFrames: Seq[EdrFrame] => Unit = _ => ()
  ): TurbulenceDataUpdater =
    TurbulenceDataUpdater(
      store,
      dir,
      onNewFrames = onNewFrames,
      feeds = feeds,
      globalLayerSwitch = switch,
      intervals = PollIntervals(20.millis, 20.millis, 20.millis)
    )

  private def eventually(condition: => Boolean, seconds: Int = 60): Unit = {
    val deadline = System.nanoTime() + seconds * 1000000000L
    while (!condition && System.nanoTime() < deadline) Thread.sleep(20)
    condition shouldBe true
    ()
  }

  /** Runs the updater's loops while `body` looks on. */
  private def running[A](updater: TurbulenceDataUpdater)(body: => A): A = {
    val fiber = updater.run().start.unsafeRunSync()
    try body
    finally fiber.cancel.unsafeRunAndForget()
  }

  test("turbulence-data/nowcast-picked-up-quickly: the nowcast is checked every minute, and a new file is loaded") {
    PollIntervals().nowcast shouldBe 1.minute
    withDataDir { dir =>
      val store = new TurbulenceStore
      val feeds = StubFeeds()
      running(updater(store, dir, feeds, switch = Some("off"))) {
        eventually(feeds.askedFor("gtgn-list") >= 3)
        feeds.nowcasts = Seq(gtgn(15))
        eventually(store.current.nowcast.exists(_.validTime == gtgn(15).validTime))
      }
      store.current.nowcast.get.levelsFt shouldBe GribFixtures.allLevelsFt.toVector
    }
  }

  test(
    "turbulence-data/nowcast-picked-up-quickly: a file that does not decode completely is skipped for the previous"
  ) {
    withDataDir { dir =>
      val store = new TurbulenceStore
      val feeds = StubFeeds()
      val u = updater(store, dir, feeds)
      feeds.nowcasts = Seq(gtgn(30), gtgn(15))
      feeds.nowcastLevels = Map("gtgn-30" -> GribFixtures.allLevelsFt.take(20))
      u.refreshNowcast()
      store.current.nowcast.map(_.validTime) shouldBe Some(gtgn(15).validTime)
      // Still uploading at the next check: the loaded one stays, and nothing older is fetched or served.
      feeds.asked.clear()
      feeds.nowcasts = Seq(gtgn(30), gtgn(15), gtgn(0))
      u.refreshNowcast()
      store.current.nowcast.map(_.validTime) shouldBe Some(gtgn(15).validTime)
      feeds.asked.asScala.toSeq shouldBe Seq("gtgn-list", "gtgn gtgn-30")
      // Complete now: picked up.
      feeds.nowcastLevels = Map.empty
      u.refreshNowcast()
      store.current.nowcast.map(_.validTime) shouldBe Some(gtgn(30).validTime)
      NowcastHandoff.latest(dir).map(_.getFileName.toString) shouldBe Some(gtgn(30).validTime.getEpochSecond.toString)
    }
  }

  test("turbulence-data/forecast-usable-while-loading: on a first run the forecast is published hour by hour") {
    withDataDir { dir =>
      val store = new TurbulenceStore
      val published = ConcurrentLinkedQueue[Int]()
      val feeds = new StubFeeds {
        override def fetchGtgLevels(cycle: GtgCycle, forecastHour: Int, levelsFt: Set[Int], destination: Path): Int = {
          published.add(store.current.forecast.size): Unit
          super.fetchGtgLevels(cycle, forecastHour, levelsFt, destination)
        }
      }
      feeds.forecast = Some(gtgCycle)
      updater(store, dir, feeds).refreshForecast()
      // Before hour N is fetched, hours 1 to N - 1 are already being served.
      published.asScala.toSeq shouldBe Range(0, 18)
      store.current.forecast.map(_.validTime) shouldBe
        Range.inclusive(1, 18).map(h => t0.plus(h.toLong, ChronoUnit.HOURS))
    }
  }

  test("turbulence-data/forecast-usable-while-loading: a first cycle cut off part way is finished, not left partial") {
    withDataDir { dir =>
      val store = new TurbulenceStore
      val feeds = StubFeeds()
      feeds.forecast = Some(gtgCycle)
      feeds.failingHours.add(4)
      val u = updater(store, dir, feeds)
      an[RuntimeException] should be thrownBy u.refreshForecast()
      store.current.forecast.size shouldBe 3
      u.refreshForecast()
      store.current.forecast.map(_.validTime) shouldBe
        Range.inclusive(1, 18).map(h => t0.plus(h.toLong, ChronoUnit.HOURS))
      // The hours already being served weren't downloaded (and their mapped files not overwritten) again.
      feeds.askedFor("gtg hour 1") shouldBe 1 + 9 // hour 1, and hours 10 to 18
      feeds.askedFor("gtg hour 4") shouldBe 2
    }
  }

  test("turbulence-data/forecast-usable-while-loading: a newer cycle replaces a cut-off one only once it is whole") {
    withDataDir { dir =>
      val store = new TurbulenceStore
      val sizes = ConcurrentLinkedQueue[Int]()
      val feeds = new StubFeeds {
        override def fetchGtgLevels(cycle: GtgCycle, forecastHour: Int, levelsFt: Set[Int], destination: Path): Int = {
          sizes.add(store.current.forecast.size): Unit
          super.fetchGtgLevels(cycle, forecastHour, levelsFt, destination)
        }
      }
      feeds.forecast = Some(gtgCycle)
      feeds.failingHours.add(4)
      val u = updater(store, dir, feeds)
      an[RuntimeException] should be thrownBy u.refreshForecast()
      sizes.clear()
      val next = gtgCycle.copy(cycleHour = "01", initTime = t0.plus(1, ChronoUnit.HOURS))
      feeds.forecast = Some(next)
      u.refreshForecast()
      sizes.asScala.toSet shouldBe Set(3) // the 3 hours in hand stay until all 18 of the newer cycle are in
      store.current.forecastIssued shouldBe Some(next.initTime)
      store.current.forecast.size shouldBe 18
    }
  }

  test("turbulence-data/forecast-usable-while-loading: a long forecast download never delays the next nowcast") {
    withDataDir { dir =>
      val store = new TurbulenceStore
      val release = CountDownLatch(1)
      val feeds = new StubFeeds {
        override def fetchGtgLevels(cycle: GtgCycle, forecastHour: Int, levelsFt: Set[Int], destination: Path): Int = {
          asked.add("gtg stuck"): Unit
          release.await(120, TimeUnit.SECONDS): Unit
          throw RuntimeException("gave up")
        }
      }
      feeds.forecast = Some(gtgCycle)
      try
        running(updater(store, dir, feeds, switch = Some("off"))) {
          eventually(feeds.askedFor("gtg stuck") == 1)
          feeds.nowcasts = Seq(gtgn(15))
          eventually(store.current.nowcast.isDefined)
          release.getCount shouldBe 1L
        }
      finally release.countDown()
    }
  }

  test("turbulence-data/nowcast-picked-up-quickly: a slow WAFS download does not hold up the next nowcast") {
    withDataDir { dir =>
      val store = new TurbulenceStore
      val downloading = CountDownLatch(1)
      val release = CountDownLatch(1)
      val feeds = new StubFeeds {
        override def wafs(
          valid: Instant,
          latestCycle: Instant,
          throttle: Throttle,
          decoding: AnyRef
        ): Option[(Instant, Vector[Array[Byte]])] = {
          downloading.countDown()
          release.await(120, TimeUnit.SECONDS): Unit
          None
        }
      }
      feeds.gfs = Some(gfsCycle)
      feeds.nowcasts = Seq(gtgn(15))
      val u = updater(store, dir, feeds)
      val globalLoad = Thread(() => u.refreshGlobal())
      val nowcastLoad = Thread(() => u.refreshNowcast())
      globalLoad.setDaemon(true)
      nowcastLoad.setDaemon(true)
      try {
        globalLoad.start()
        downloading.await(60, TimeUnit.SECONDS) shouldBe true
        nowcastLoad.start()
        nowcastLoad.join(60000)
        store.current.nowcast.map(_.validTime) shouldBe Some(gtgn(15).validTime)
      } finally {
        release.countDown()
        globalLoad.join(120000)
        nowcastLoad.join(120000)
      }
    }
  }

  test("edr-model-preview/edr-model-preview-redraws-everything: downloaded and cached frames; disk stays raw") {
    withDataDir { dir =>
      val raised = EdrModel
        .parseBytes(scala.io.Source.fromResource("edr/raise-low.json").mkString.getBytes("UTF-8"))
        .toOption
        .get
      val store = new TurbulenceStore(model = Some(raised))
      val feeds = StubFeeds()
      feeds.nowcasts = Seq(gtgn(15))
      feeds.forecast = Some(gtgCycle)
      feeds.gfs = Some(gfsCycle)
      val u = updater(store, dir, feeds)
      u.refreshNowcast()
      u.refreshForecast()
      u.refreshGlobal()
      def check(data: TurbulenceData): Unit = {
        (data.forecast :+ data.nowcast.get).foreach { frame =>
          frame.id should endWith(raised.tag)
          frame.levels.values.count(_.remap == null) shouldBe 0
        }
        data.global.size shouldBe 16
        data.global.foreach(f => f.levels.values.count(_.remap != null) shouldBe 0) // left as it is
      }
      check(store.current)
      // What is on disk is raw: the same files read without a model hold the values as downloaded.
      val plain = new TurbulenceStore
      updater(plain, dir, StubFeeds()).loadCached()
      plain.current.nowcast.get.levels(6000).data shouldBe store.current.nowcast.get.levels(6000).data
      plain.current.nowcast.get.levels.values.count(_.remap != null) shouldBe 0
      // And a restart with the model on draws them through it again, without downloading.
      val restarted = new TurbulenceStore(model = Some(raised))
      updater(restarted, dir, StubFeeds()).loadCached()
      check(restarted.current)
    }
  }

  /** What a previous run leaves on disk: a complete nowcast, forecast and global cycle, and newer unfinished ones. */
  private def leaveCache(dir: Path): Unit = {
    def layer(path: Path, points: Int, edr: Float): Unit = {
      Files.createDirectories(path)
      Files.write(path.resolve("35000.u8"), Array.fill(points)(EdrLayer.encode(edr))): Unit
    }
    def complete(path: Path): Unit = Files.writeString(path.resolve("COMPLETE"), "url"): Unit
    val conus = LambertGrid.nx * LambertGrid.ny
    val world = GlobalGrid.nx * GlobalGrid.ny
    val at = (hours: Int) => t0.plus(hours.toLong, ChronoUnit.HOURS).getEpochSecond.toString
    Seq(0 -> true, 1 -> true, 2 -> false).foreach { case (h, done) =>
      val nowcast = dir.resolve("nowcast").resolve(at(h))
      layer(nowcast, conus, 0.1f * (h + 1))
      if (done) complete(nowcast)
      val forecast = dir.resolve("forecast").resolve(at(h))
      layer(forecast.resolve("f01"), conus, 0.1f * (h + 1))
      if (done) complete(forecast)
      val globalCycle = dir.resolve("global").resolve(at(h))
      layer(globalCycle.resolve("f03"), world, 0.1f * (h + 1))
      if (done) complete(globalCycle)
    }
  }

  test("turbulence-data/cached-data-survives-restart: the newest complete cycles on disk load before any download") {
    withDataDir { dir =>
      leaveCache(dir)
      val store = new TurbulenceStore
      val atFirstDownload = ConcurrentLinkedQueue[(Option[Instant], Option[Instant], Option[Instant])]()
      val feeds = new StubFeeds {
        override def gtgnFiles(): Seq[GtgnFile] = {
          val d = store.current
          atFirstDownload.add((d.nowcast.map(_.validTime), d.forecastIssued, d.globalIssued)): Unit
          super.gtgnFiles()
        }
      }
      val newest = t0.plus(1, ChronoUnit.HOURS) // the 02 cycles never completed
      running(updater(store, dir, feeds)) {
        eventually(!atFirstDownload.isEmpty)
      }
      atFirstDownload.peek() shouldBe ((Some(newest), Some(newest), Some(newest)))
      store.current.nowcast.get.edrAt(39, -98, 35000) shouldBe 0.2 +- 0.003
      store.current.global.head.validTime shouldBe newest.plus(3, ChronoUnit.HOURS)
    }
  }

  test("turbulence-data/global-layer-refresh: a new GFS cycle is checked for every 10 minutes and published by hour") {
    PollIntervals().global shouldBe 10.minutes
    withDataDir { dir =>
      val store = new TurbulenceStore
      val published = ConcurrentLinkedQueue[Int]()
      val feeds = new StubFeeds {
        override def fetchGfsHour(cycle: GfsCycle, forecastHour: Int, destination: Path): Unit = {
          published.add(store.current.global.size): Unit
          super.fetchGfsHour(cycle, forecastHour, destination)
        }
      }
      feeds.gfs = Some(gfsCycle)
      updater(store, dir, feeds).refreshGlobal()
      feeds.asked.peek() shouldBe "gfs-list 48" // a cycle counts once its 48-hour forecast is there
      published.asScala.toSeq shouldBe Range(0, 16)
      store.current.global.map(_.validTime) shouldBe
        Range.inclusive(3, 48, 3).map(h => t0.plus(h.toLong, ChronoUnit.HOURS))

      // A restart serves the cycle from disk and does not download it again.
      val restarted = new TurbulenceStore
      val feedsAfter = StubFeeds()
      feedsAfter.gfs = Some(gfsCycle)
      val u = updater(restarted, dir, feedsAfter)
      u.loadCached()
      restarted.current.global.size shouldBe 16
      u.refreshGlobal()
      feedsAfter.askedFor("gfs hour") shouldBe 0
    }
  }

  test("turbulence-data/global-layer-refresh: a first cycle cut off part way is finished at the next check") {
    withDataDir { dir =>
      val store = new TurbulenceStore
      val feeds = StubFeeds()
      feeds.gfs = Some(gfsCycle)
      feeds.failingHours.add(12)
      val u = updater(store, dir, feeds)
      an[RuntimeException] should be thrownBy u.refreshGlobal()
      store.current.global.size shouldBe 3
      u.refreshGlobal()
      store.current.global.map(_.validTime) shouldBe
        Range.inclusive(3, 48, 3).map(h => t0.plus(h.toLong, ChronoUnit.HOURS))
      feeds.askedFor("gfs hour 3") shouldBe 1 + 4 // hour 3, and hours 30, 33, 36, 39
      feeds.askedFor("gfs hour 12") shouldBe 2
    }
  }

  test("turbulence-data/global-layer-refresh: only the winds and heights are asked of the NOMADS GRIB filter") {
    val url = NomadsClient.gfsFilterUrl(gfsCycle, 6, GfsTurbulence.pressureLevelsHpa)
    url should startWith("https://nomads.ncep.noaa.gov/cgi-bin/filter_gfs_0p25.pl?")
    val vars = "var_([A-Z]+)=on".r.findAllMatchIn(url).map(_.group(1)).toList
    vars shouldBe List("UGRD", "VGRD", "HGT")
    "lev_[0-9]+_mb=on".r.findAllIn(url).size shouldBe GfsTurbulence.pressureLevelsHpa.size
    url should include("file=gfs.t00z.pgrb2.0p25.f006")
  }

  test("turbulence-data/global-layer-switch: off downloads nothing, serves nothing and counts as loaded") {
    withDataDir { dir =>
      leaveCache(dir)
      val store = new TurbulenceStore(loading = TurbulenceDataUpdater.sources)
      val feeds = StubFeeds()
      feeds.gfs = Some(gfsCycle)
      running(updater(store, dir, feeds, switch = Some("off"))) {
        eventually(store.current.loading.isEmpty)
        eventually(feeds.askedFor("gtg-list") >= 3)
      }
      feeds.askedFor("gfs") shouldBe 0
      store.current.global shouldBe empty
    }
  }

  test("turbulence-data/global-layer-switch: any other value, or none, keeps it on") {
    Seq(None, Some("on"), Some(""), Some("1")).foreach { switch =>
      withDataDir { dir =>
        val store = new TurbulenceStore
        val feeds = StubFeeds()
        running(updater(store, dir, feeds, switch = switch)) {
          eventually(feeds.askedFor("gfs-list") >= 1)
        }
      }
    }
  }

  test("turbulence-data/global-layer-switch: the Docker image sets it on") {
    val cwd = Paths.get(sys.props.getOrElse("user.dir", ".")).toAbsolutePath
    val dockerfile = Seq(cwd, cwd.getParent).map(_.resolve("Dockerfile")).find(Files.exists(_)).get
    val lines = Files.readAllLines(dockerfile).asScala.toSeq.map(_.trim.stripSuffix("\\").trim)
    lines should contain("TURBOL_GLOBAL_LAYER=on")
  }
}
