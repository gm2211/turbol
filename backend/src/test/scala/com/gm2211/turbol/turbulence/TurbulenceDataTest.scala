/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.turbulence

import cats.effect.IO
import com.gm2211.turbol.endpoints.TurbulenceEndpoint
import com.gm2211.turbol.util.BaseTest
import com.sun.net.httpserver.HttpServer
import io.circe.ACursor
import io.circe.parser.parse
import org.http4s.{Method, Request, Uri}

import java.net.InetSocketAddress
import java.nio.file.{Files, Path}
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.concurrent.ConcurrentLinkedQueue
import scala.jdk.CollectionConverters.*

class TurbulenceDataTest extends BaseTest {
  import TurbulenceTestData.*

  private val t0 = Instant.parse("2026-10-12T00:00:00Z")
  private def hours(h: Int): Instant = t0.plus(h.toLong, ChronoUnit.HOURS)

  private def get(store: TurbulenceStore, path: String): io.circe.Json = {
    val app = TurbulenceEndpoint(store, TileRenderer(), VolumeSampler()).routes.orNotFound
    val body = app.run(Request[IO](Method.GET, Uri.unsafeFromString(path))).flatMap(_.as[String]).unsafeRunSync()
    parse(body).toOption.get
  }

  private def point(store: TurbulenceStore, lat: Double, lon: Double, time: Instant): ACursor =
    get(store, s"/point?lat=$lat&lon=$lon&alt=35000&time=${time.getEpochSecond}").hcursor

  // --- forecast levels ------------------------------------------------------------------------------------------

  test("turbulence-data/forecast-fetches-only-needed-levels: byte ranges of the wanted EDR messages only") {
    // A forecast-hour file as NOMADS serves it: two fields on each of the 51 levels, each message 100 bytes.
    val levels = GribFixtures.allLevelsFt
    val rows = levels.flatMap(ft => Seq("CATEDR" -> ft, "EDPARM" -> ft))
    val idx = rows.zipWithIndex.map { case ((param, ft), k) =>
      s"${k + 1}:${k * 100}:d=2026101200:$param:${math.round(ft * 0.3048)} m above mean sea level:1 hour fcst:"
    }.mkString("", "\n", "\n")
    val file = Array.tabulate[Byte](rows.size * 100)(i => (i / 100).toByte)
    val requests = ConcurrentLinkedQueue[Option[String]]()
    val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
    server.createContext(
      "/",
      exchange => {
        val range = Option(exchange.getRequestHeaders.getFirst("Range"))
        val body =
          if (exchange.getRequestURI.getPath.endsWith(".idx")) idx.getBytes("UTF-8")
          else {
            requests.add(range): Unit
            range.fold(file) { r =>
              val bounds = "[0-9]+".r.findAllIn(r).map(_.toInt).toVector
              java.util.Arrays.copyOfRange(file, bounds(0), bounds(1) + 1)
            }
          }
        exchange.sendResponseHeaders(if (range.isDefined) 206 else 200, body.length.toLong)
        exchange.getResponseBody.write(body)
        exchange.close()
      }
    )
    server.start()
    val out = Files.createTempFile("gtg", ".grib2")
    try {
      val cycle = GtgCycle(s"http://127.0.0.1:${server.getAddress.getPort}/", "00", t0)
      val wanted = TurbulenceDataUpdater.forecastLevelsFt
      NomadsClient.fetchGtgLevels(cycle, 1, wanted, out) shouldBe wanted.size
      val expected = rows.zipWithIndex.collect { case (("EDPARM", ft), k) if wanted(ft) => k }
      // One ranged request per wanted message; the whole file is never asked for.
      requests.asScala.toSeq shouldBe expected.map(k => Some(s"bytes=${k * 100}-${k * 100 + 99}"))
      val written = Files.readAllBytes(out)
      written.length shouldBe expected.size * 100
      written.indices.find(i => written(i) != expected(i / 100).toByte) shouldBe None
      ()
    } finally {
      server.stop(0)
      Files.delete(out)
    }
  }

  test("turbulence-data/forecast-fetches-only-needed-levels: every 1,000 ft FL300 to FL450 and six lower levels") {
    val fl300to450 = Range.inclusive(30000, 45000, 1000)
    val expected: Set[Int] = Set(3000, 6000, 10000, 15000, 20000, 25000) ++ fl300to450
    (TurbulenceDataUpdater.forecastLevelsFt == expected) shouldBe true
  }

  test("turbulence-data/nowcast-blended-into-first-hour: full to its valid time, gone an hour later") {
    val store = new TurbulenceStore
    store.setNowcast(uniformFrame(FrameKind.Nowcast, t0, Map(35000 -> 0.4)))
    store.setForecast(Vector(1 -> 0.1, 2 -> 0.3).map { case (h, edr) =>
      uniformFrame(FrameKind.Forecast, hours(h), Map(35000 -> edr))
    })
    Seq(-20 -> 0.4, 0 -> 0.4, 15 -> 0.325, 30 -> 0.25, 45 -> 0.175, 60 -> 0.1, 90 -> 0.2, 120 -> 0.3).foreach {
      case (minutes, edr) =>
        withClue(s"$minutes min: ") {
          store.sample(39, -98, 35000, t0.plus(minutes.toLong, ChronoUnit.MINUTES)).edr shouldBe edr +- 0.003
        }
    }
  }

  // --- status, coverage -----------------------------------------------------------------------------------------

  test("turbulence-data/status-lists-loaded-frames: frames, thresholds, coverage, outline and the global layer") {
    val store = new TurbulenceStore
    store.setNowcast(uniformFrame(FrameKind.Nowcast, t0, Map(30000 -> 0.1, 35000 -> 0.1)))
    store.setForecast(Vector(uniformFrame(FrameKind.Forecast, hours(1), Map(35000 -> 0.1))))
    store.setGlobal(Vector(uniformFrame(FrameKind.Global, hours(3), Map(35000 -> 0.1))), Some(hours(-6)))
    val status = get(store, "/status").hcursor
    val nowcast = status.downField("nowcast")
    nowcast.get[Instant]("validTime") shouldBe Right(t0)
    nowcast.get[Instant]("issued") shouldBe Right(t0)
    nowcast.get[Seq[Int]]("levelsFt") shouldBe Right(Seq(30000, 35000))
    val forecast = status.downField("forecast").downN(0)
    forecast.get[Instant]("validTime") shouldBe Right(hours(1))
    forecast.get[String]("id") shouldBe
      Right(TurbulenceEndpoint.frameId(store.current.forecast.head, store.current))
    Seq("Light", "Medium", "Heavy").foreach { c =>
      status.downField("thresholds").downField(c).get[Double]("light").isRight shouldBe true
    }
    val (south, west, north, east) = LambertGrid.boundingBox
    status.get[Map[String, Double]]("coverage") shouldBe
      Right(Map("south" -> south, "west" -> west, "north" -> north, "east" -> east))
    status.get[Seq[Seq[Double]]]("gtgOutline").map(_.size) shouldBe Right(LambertGrid.outline().size)
    val global = status.downField("global")
    global.get[String]("source") shouldBe Right("WAFS (AWC) + NOAA GFS")
    global.get[Double]("resolutionKm") shouldBe Right(GlobalGrid.resolutionKm)
    global.get[Instant]("issued") shouldBe Right(hours(3))
    global.get[Seq[Instant]]("validTimes") shouldBe Right(Seq(hours(3)))
    global.get[Instant]("wafsIssued") shouldBe Right(hours(-6))
    ()
  }

  test("turbulence-data/outside-coverage-is-no-data: no EDR and NoData, before the global layer and past its end") {
    val store = new TurbulenceStore
    store.setForecast(Vector(uniformFrame(FrameKind.Forecast, t0, Map(35000 -> 0.3))))
    def noData(c: ACursor): Unit = {
      c.downField("edr").succeeded shouldBe false
      c.get[String]("category") shouldBe Right("NoData")
      c.get[String]("source") shouldBe Right("NoData")
      ()
    }
    noData(point(store, 51.5, -0.1, t0)) // London, global layer not loaded
    store.setGlobal(Vector(uniformFrame(FrameKind.Global, t0, Map(35000 -> 0.2))))
    point(store, 51.5, -0.1, hours(3)).get[String]("source") shouldBe Right("Global")
    noData(point(store, 51.5, -0.1, t0.plus(181, ChronoUnit.MINUTES))) // past the last frame by over 3 h
  }

  // --- the global layer -----------------------------------------------------------------------------------------

  test("turbulence-data/global-layer-outside-gtg: 0.25 degree, 3-hourly to 48 h, reported as Global") {
    GlobalGrid.resolutionDeg shouldBe 0.25
    TurbulenceDataUpdater.globalForecastHours.toList shouldBe Range.inclusive(3, 48, 3).toList
    // 12 of the forecast's levels, the ones Flight Packs carry.
    GfsTurbulence.levelsFt.size shouldBe 12
    GfsTurbulence.levelsFt.filterNot(TurbulenceDataUpdater.forecastLevelsFt) shouldBe empty

    val store = new TurbulenceStore
    store.setGlobal(Vector(3, 6).map(h => uniformFrame(FrameKind.Global, hours(h), Map(35000 -> h * 0.05))))
    for ((lat, lon) <- Seq((51.5, -0.1), (-33.9, 151.2), (35.0, 139.7), (-75.0, -40.0))) {
      val c = point(store, lat, lon, t0.plus(270, ChronoUnit.MINUTES)) // halfway between the +3 h and +6 h frames
      c.get[String]("source") shouldBe Right("Global")
      c.get[Double]("edr").toOption.get shouldBe 0.225 +- 0.003
    }
  }

  test("turbulence-data/global-layer-outside-gtg: a point of GTG's grid with no GTG value gets the global one") {
    val store = new TurbulenceStore
    store.setForecast(Vector(uniformFrame(FrameKind.Forecast, t0, Map(35000 -> Double.NaN))))
    store.setGlobal(Vector(uniformFrame(FrameKind.Global, t0, Map(35000 -> 0.2))))
    val c = point(store, 39, -98, t0)
    c.get[String]("source") shouldBe Right("Global")
    c.get[Double]("edr").toOption.get shouldBe 0.2 +- 0.003
  }

  test("turbulence-data/global-blend-at-gtg-edge: linear in the distance to the edge over 40 cells, 120 km") {
    LambertGrid.blendCells shouldBe 40
    val store = new TurbulenceStore
    store.setForecast(Vector(uniformFrame(FrameKind.Forecast, t0, Map(35000 -> 0.1))))
    store.setGlobal(Vector(uniformFrame(FrameKind.Global, t0, Map(35000 -> 0.5))))
    for (cells <- Seq(0, 10, 20, 30, 40, 60)) {
      val (lat, lon) = LambertGrid.latLonAt(LambertGrid.nx - 1 - cells, LambertGrid.ny / 2)
      val w = math.min(1.0, cells / 40.0)
      store.sample(lat, lon, 35000, t0).edr shouldBe (w * 0.1 + (1 - w) * 0.5) +- 0.003
    }
  }

  // Shear per level (m/s of wind added at each pressure level), and each level's height.
  private val heights: Int => Double = hPa => 44330.0 * (1 - math.pow(hPa / 1013.25, 0.1903))
  private def decoded(dir: Path, shearPerKm: Double, wafs: Option[Vector[Array[Byte]]] = None) = {
    val file = dir.resolve(s"gfs-$shearPerKm.grib2")
    GribFixtures.writeGfs(file, hPa => shearPerKm * heights(hPa) / 1000, _ => 0.0, hPa => 1000 + heights(hPa))
    GfsTurbulence.decodeToLayers(file, dir.resolve(s"layers-$shearPerKm-${wafs.isDefined}"), wafs)
  }

  private def withTmp[A](body: Path => A): A = {
    val dir = Files.createTempDirectory("gfs-synthetic")
    try body(dir)
    finally TurbulenceDataUpdater.deleteRecursively(dir)
  }

  test("turbulence-data/global-layer-matches-gtg: Ellrod TI1, shear times deformation, through the per-level table") {
    withTmp { dir =>
      val field = GribFixtures.gfsFieldValues(dir)
      val shear = 0.006 // (m/s) per m, the same between every pair of levels
      val layers = decoded(dir, shear * 1000)
      // Deformation of the synthetic winds (u and v are the field plus a constant per level).
      val deformation = GfsTurbulence.deformation(field, field)
      val points = Seq((51.5, -30.0), (45.0, -40.0), (-35.0, 150.0), (30.0, 140.0), (60.0, -20.0))
      for {
        (ft, t) <- GfsTurbulence.levelsFt.zipWithIndex
        (lat, lon) <- points
      } {
        val p = GlobalGrid.nearestIndex(lat, lon)
        // v carries no shear, so the vertical wind shear is u's alone.
        val ti1 = (shear * deformation(p)).toFloat
        layers(ft).edrAtIndex(p) shouldBe GfsTurbulence.edrFromTi1(t, ti1) +- 0.008
      }
    }
  }

  test("turbulence-data/global-layer-uses-wafs: blended 80 to 20 from FL140 up, the GFS index alone below") {
    Wafs.table.weight shouldBe 0.8
    Wafs.table.levelsFl shouldBe Vector(140, 180, 240, 270, 300, 340, 390, 450)
    withTmp { dir =>
      val wafsEdr = 0.4
      val grid = Array.fill(GlobalGrid.nx * GlobalGrid.ny)(EdrLayer.encode(wafsEdr.toFloat))
      val alone = decoded(dir, 6)
      val blended = decoded(dir, 6, Some(Vector.fill(8)(grid)))
      val p = GlobalGrid.nearestIndex(45, -40)
      GfsTurbulence.levelsFt.filter(_ < 14000).foreach { ft =>
        blended(ft).edrAtIndex(p) shouldBe alone(ft).edrAtIndex(p)
      }
      val above = GfsTurbulence.levelsFt.filter(_ >= 14000)
      above.size shouldBe 9
      above.foreach { ft =>
        val level = Wafs.blendLevel(ft).get
        // 80% WAFS and 20% the GFS index: the same as if both were that mix.
        val gfs = alone(ft).edrAtIndex(p)
        val mix = 0.8 * wafsEdr + 0.2 * gfs
        blended(ft).edrAtIndex(p) shouldBe Wafs.blend(level, mix, mix) +- 0.02
        Wafs.blend(level, 0.5, 0.0) shouldBe Wafs.blend(level, 0.4, 0.4) +- 1e-9
      }
      ()
    }
  }

  test("turbulence-data/global-layer-uses-wafs: the newest WAFS cycle with the hour, 6 to 48 hours ahead") {
    val latest = hours(12)
    Wafs.cyclesFor(hours(18), latest) shouldBe Seq(hours(12) -> 6, hours(6) -> 12, hours(0) -> 18)
    Wafs.cyclesFor(hours(15), latest) shouldBe Seq(hours(6) -> 9, hours(0) -> 15) // +3 h isn't published
    Wafs.cyclesFor(hours(60), latest).map(_._2) shouldBe Seq(48)
    Wafs.cyclesFor(hours(63), latest) shouldBe empty
  }
}
