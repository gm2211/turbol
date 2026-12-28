/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.turbulence

import com.gm2211.turbol.endpoints.TurbulenceEndpoint
import com.gm2211.turbol.util.BaseTest
import io.circe.Json
import io.circe.parser.parse
import org.scalatest.EitherValues

import java.io.ByteArrayInputStream
import java.nio.ByteBuffer
import java.nio.file.Files
import java.time.Instant
import javax.imageio.ImageIO
import scala.collection.immutable.SortedMap
import scala.io.Source

class EdrModelTest extends BaseTest with EitherValues {
  private def resource(name: String): String = Source.fromResource(s"edr/$name.json").mkString
  private def loaded(name: String): EdrModel = EdrModel.parseBytes(resource(name).getBytes("UTF-8")).value
  private lazy val identityModel = loaded("identity")
  private lazy val raiseLow = loaded("raise-low")

  private val valid = Instant.parse("2026-12-04T12:00:00Z")

  private def uniform(kind: FrameKind, edrByLevel: Map[Int, Double]): EdrFrame =
    TurbulenceTestData.uniformFrame(kind, valid, edrByLevel)

  // Every grid point gets a different code (mod 255), plus some missing ones.
  private def patterned(kind: FrameKind, levels: Seq[Int]): EdrFrame = {
    val pattern = Array.tabulate[Byte](LambertGrid.nx * LambertGrid.ny)(k =>
      if (k % 101 == 0) EdrLayer.missing else (k % 255).toByte
    )
    EdrFrame(kind, valid, valid, SortedMap.from(levels.map(l => l -> EdrLayer(l, ByteBuffer.wrap(pattern)))))
  }

  // Arrays compared element by element (scalatest's `toSeq` on an Array here wraps it instead of comparing contents).
  private def same(a: Array[Byte], b: Array[Byte]): Unit = (java.util.Arrays.equals(a, b) shouldBe true): Unit
  private def differ(a: Array[Byte], b: Array[Byte]): Unit = (java.util.Arrays.equals(a, b) shouldBe false): Unit

  private def pixels(png: Array[Byte]): Vector[Int] = {
    val image = ImageIO.read(ByteArrayInputStream(png))
    Vector.tabulate(256 * 256)(k => image.getRGB(k % 256, k / 256))
  }

  // --- loader ---------------------------------------------------------------------------------------------------

  private def edited(f: Json => Json): Either[String, EdrModel] =
    EdrModel.parseBytes(f(parse(resource("identity")).value).noSpaces.getBytes("UTF-8"))

  private def row(values: Seq[Double]): Json = Json.arr(values.map(Json.fromDoubleOrNull)*)
  private val ramp = Seq.tabulate(255)(_ * 0.005)
  private def withTables(nowcast: Seq[Seq[Double]]): Json => Json =
    _.mapObject(_.add(
      "tables",
      Json.obj("nowcast" -> Json.arr(nowcast.map(row)*), "forecast" -> Json.arr(Seq(ramp, ramp).map(row)*))
    ))

  test("the fixtures load") {
    identityModel.name shouldBe "identity-test"
    identityModel.trainedAt shouldBe "2026-12-04T00:00:00Z"
    identityModel.tag should fullyMatch regex "m[0-9a-f]{8}"
    raiseLow.tag should not be identityModel.tag
  }

  test(
    "edr-model-preview/edr-model-preview-fails-fast: each kind of invalid model is rejected with a message naming the problem"
  ) {
    def rejected(f: Json => Json, mentions: String): Unit =
      withClue(mentions)(edited(f).left.value should include(mentions)): Unit

    EdrModel.parseBytes("not json".getBytes("UTF-8")).left.value should include("not valid JSON")
    rejected(_.mapObject(_.add("version", Json.fromInt(2))), "unsupported version 2")
    rejected(_.mapObject(_.remove("version")), "version")
    rejected(_.mapObject(_.add("name", Json.fromString(" "))), "'name' is empty")
    rejected(_.mapObject(_.remove("trained_at")), "trained_at")
    rejected(_.mapObject(_.add("edr_step", Json.fromDoubleOrNull(0.01))), "edr_step")
    rejected(_.mapObject(_.add("altitudes_ft", Json.arr())), "'altitudes_ft' is empty")
    rejected(
      _.mapObject(_.add("altitudes_ft", Json.arr(Json.fromInt(40000), Json.fromInt(5000)))),
      "strictly ascending"
    )
    rejected(
      _.mapObject(_.add("altitudes_ft", Json.arr(Json.fromInt(5000), Json.fromInt(5000)))),
      "strictly ascending"
    )
    rejected(_.mapObject(_.add("altitudes_ft", Json.arr(Json.fromInt(5000)))), "2 rows for 1 altitudes")
    rejected(_.mapObject(_.remove("tables")), "tables.nowcast")
    rejected(withTables(Seq(ramp, ramp.take(254))), "tables.nowcast[1] has 254 entries")
    rejected(withTables(Seq(ramp, ramp :+ 0.0)), "tables.nowcast[1] has 256 entries")
    rejected(
      withTables(Seq(ramp, ramp)).andThen(_.mapObject(_.add("tables", Json.obj("nowcast" -> Json.arr())))),
      "tables"
    )
    rejected(withTables(Seq(ramp, ramp.updated(100, 0.0))), "not non-decreasing")
    rejected(withTables(Seq(ramp, ramp.map(_ + 1.0))), "outside 0 to 1.27")
    rejected(withTables(Seq(ramp.map(_ - 0.01), ramp)), "outside 0 to 1.27")
    rejected(withTables(Seq(ramp, ramp.updated(5, Double.NaN))), "tables.nowcast[1]")
  }

  test("edr-model-preview/edr-model-preview-fails-fast: a model table with a missing forecast table is rejected") {
    val json = parse(resource("identity")).value
    val noForecast = json.mapObject(_.add(
      "tables",
      Json.obj("nowcast" -> json.hcursor.downField("tables").downField("nowcast").focus.get)
    ))
    EdrModel.parseBytes(noForecast.noSpaces.getBytes("UTF-8")).left.value should include("tables.forecast")
  }

  test(
    "edr-model-preview/edr-model-preview-fails-fast: TURBOL_EDR_MODEL: unset or empty is off, a good file loads, anything else fails loudly"
  ) {
    EdrModel.fromEnv(Map.empty) shouldBe None
    EdrModel.fromEnv(Map(EdrModel.envVar -> "")) shouldBe None
    EdrModel.fromEnv(Map(EdrModel.envVar -> "  ")) shouldBe None

    val dir = Files.createTempDirectory("edr-model-test")
    try {
      val good = dir.resolve("good.json")
      Files.writeString(good, resource("raise-low"))
      EdrModel.fromEnv(Map(EdrModel.envVar -> good.toString)).map(_.name) shouldBe Some("raise-low-test")

      val bad = dir.resolve("bad.json")
      Files.writeString(bad, resource("identity").replace("\"version\":1", "\"version\":9"))
      val e1 = intercept[IllegalArgumentException](EdrModel.fromEnv(Map(EdrModel.envVar -> bad.toString)))
      e1.getMessage should (include(EdrModel.envVar) and include(bad.toString) and include("unsupported version 9"))

      val e2 = intercept[IllegalArgumentException](
        EdrModel.fromEnv(Map(EdrModel.envVar -> dir.resolve("missing.json").toString))
      )
      e2.getMessage should include("no such file")
    } finally {
      Files.list(dir).forEach(p => Files.delete(p))
      Files.delete(dir)
    }
  }

  // --- byte tables ----------------------------------------------------------------------------------------------

  test(
    "edr-model-preview/edr-model-preview-redraws-everything: the byte table interpolates between altitude rows, clamps outside them, and keeps missing missing"
  ) {
    // raise-low nowcast: +0.1 at 5000 ft (20 codes), none at 40000 ft.
    raiseLow.byteTable(FrameKind.Nowcast, 5000)(100) shouldBe 120.toByte
    raiseLow.byteTable(FrameKind.Nowcast, 40000)(100) shouldBe 100.toByte
    raiseLow.byteTable(FrameKind.Nowcast, 22500)(100) shouldBe 110.toByte // halfway
    raiseLow.byteTable(FrameKind.Nowcast, 100)(100) shouldBe 120.toByte // below the first row: clamped
    raiseLow.byteTable(FrameKind.Nowcast, 50000)(100) shouldBe 100.toByte // above the last row: clamped
    // the forecast has its own table
    raiseLow.byteTable(FrameKind.Forecast, 22500)(100) shouldBe 140.toByte
    // missing stays missing, whatever the altitude; values cap at the largest code
    for {
      lvl <- Seq(100, 5000, 22500, 50000)
      kind <- Seq(FrameKind.Nowcast, FrameKind.Forecast)
    } {
      raiseLow.byteTable(kind, lvl)(255) shouldBe EdrLayer.missing
      raiseLow.byteTable(kind, lvl).length shouldBe 256
    }
    raiseLow.byteTable(FrameKind.Nowcast, 5000)(254) shouldBe 254.toByte
    // identity changes nothing
    for {
      lvl <- Seq(100, 5000, 17000, 40000, 50000)
      kind <- Seq(FrameKind.Nowcast, FrameKind.Forecast)
    } {
      val table: Array[Byte] = identityModel.byteTable(kind, lvl)
      same(table, Array.tabulate[Byte](256)(_.toByte))
    }
  }

  // --- frames ---------------------------------------------------------------------------------------------------

  test(
    "edr-model-preview/edr-model-preview-caches-never-mix: a model changes the id of nowcast and forecast frames only, and Global frames are untouched"
  ) {
    val nowcast = uniform(FrameKind.Nowcast, Map(5000 -> 0.5))
    val forecast = uniform(FrameKind.Forecast, Map(5000 -> 0.5))
    val global = TurbulenceTestData.uniformFrame(FrameKind.Global, valid, Map(5000 -> 0.5))
    nowcast.id shouldBe s"n${valid.getEpochSecond}"
    raiseLow(nowcast).id shouldBe nowcast.id + raiseLow.tag
    raiseLow(forecast).id shouldBe forecast.id + raiseLow.tag
    identityModel(nowcast).id should not be nowcast.id
    identityModel(nowcast).id should not be raiseLow(nowcast).id
    // ids stay usable as URL segments and nginx directory names, and the part before any "_" is still the frame
    raiseLow(forecast).id should fullyMatch regex "[A-Za-z0-9.-]+"
    TurbulenceEndpoint.frameId(raiseLow(nowcast), TurbulenceData(None, Vector.empty)) shouldBe raiseLow(nowcast).id
    (raiseLow(global) eq global) shouldBe true
    raiseLow(global).id shouldBe global.id
    raiseLow(global).levels(5000).remap shouldBe null
  }

  test(
    "edr-model-preview/edr-model-preview-off-by-default: with no model a frame is exactly what it was: plain id, no remap"
  ) {
    val frame = uniform(FrameKind.Nowcast, Map(5000 -> 0.5))
    frame.id shouldBe s"n${valid.getEpochSecond}"
    frame.modelTag shouldBe ""
    frame.levels(5000).remap shouldBe null
    new TurbulenceStore().model shouldBe None
    frame.edrAt(39, -98, 5000) shouldBe 0.5 +- 1e-9
  }

  test(
    "edr-model-preview/edr-model-preview-redraws-everything: a remapped layer reads through the table; the buffer underneath stays raw"
  ) {
    val frame = uniform(FrameKind.Nowcast, Map(5000 -> 0.5, 40000 -> 0.5))
    val remapped = raiseLow(frame)
    remapped.edrAt(39, -98, 5000) shouldBe 0.6 +- 1e-9
    remapped.edrAt(39, -98, 40000) shouldBe 0.5 +- 1e-9
    remapped.edrAt(39, -98, 22500) shouldBe 0.55 +- 1e-9
    frame.levels(5000).data eq remapped.levels(5000).data shouldBe true
    frame.edrAt(39, -98, 5000) shouldBe 0.5 +- 1e-9
  }

  test("edr-model-preview/edr-model-preview-redraws-everything: missing stays missing through the layer") {
    val bytes = Array.fill[Byte](LambertGrid.nx * LambertGrid.ny)(EdrLayer.missing)
    val frame = EdrFrame(FrameKind.Nowcast, valid, valid, SortedMap(5000 -> EdrLayer(5000, ByteBuffer.wrap(bytes))))
    raiseLow(frame).levels(5000).byteAt(0) shouldBe EdrLayer.missing
    raiseLow(frame).edrAt(39, -98, 5000).isNaN shouldBe true
  }

  // --- readers of the bytes -------------------------------------------------------------------------------------

  test("an identity table gives the same tiles, volume, pack and point lookups") {
    val raw = patterned(FrameKind.Nowcast, Seq(3000, 35000))
    val remapped = identityModel(raw)
    val renderer = TileRenderer()
    for {
      (z, x, y) <- Seq((5, 7, 12), (6, 14, 25), (4, 3, 6))
      level <- Seq(3000, 35000)
    } {
      same(renderer.render(remapped, None, level, z, x, y), renderer.render(raw, None, level, z, x, y))
    }
    val volumes = VolumeSampler()
    same(volumes.volumeGzip(remapped, None, 24), volumes.volumeGzip(raw, None, 24))
    val grid = PackGrid(40.64, -73.78, 33.94, -118.41)
    same(FlightPack.encode(grid, PackSlab(remapped, 100, 160)), FlightPack.encode(grid, PackSlab(raw, 100, 160)))
    val a = new TurbulenceStore(model = Some(identityModel))
    val b = new TurbulenceStore
    a.setNowcast(remapped)
    b.setNowcast(raw)
    for ((lat, lon, alt) <- Seq((39.0, -98.0, 3000.0), (35.2, -101.5, 20000.0), (44.0, -90.0, 35000.0))) {
      a.sample(lat, lon, alt, valid).edr.isNaN shouldBe b.sample(lat, lon, alt, valid).edr.isNaN
      if (!b.sample(lat, lon, alt, valid).edr.isNaN) {
        (a.sample(lat, lon, alt, valid) shouldBe b.sample(lat, lon, alt, valid)): Unit
      }
    }
  }

  test(
    "edr-model-preview/edr-model-preview-redraws-everything: a synthetic table changes tiles, volume, pack and point lookups as expected"
  ) {
    val raw = uniform(FrameKind.Nowcast, Map(6000 -> 0.05, 40000 -> 0.05))
    val remapped = raiseLow(raw)
    // tiles: the 6000 ft layer is redrawn through the table (code 10 to 29: the +0.1 of 5000 ft, eased by 1000/40000 of the way to 40000 ft), the 40000 ft one, where the table is the identity, is not
    val renderer = TileRenderer()
    val (z, x, y) = (5, 7, 12)
    val lowRaw = pixels(renderer.render(raw, None, 6000, z, x, y))
    val lowNew = pixels(renderer.render(remapped, None, 6000, z, x, y))
    lowNew should not be lowRaw
    pixels(renderer.render(raw, None, 40000, z, x, y)) shouldBe pixels(renderer.render(remapped, None, 40000, z, x, y))
    // the same position as the raw frame's neighbouring code would have drawn
    // (a frame of its own: the renderer caches by frame id, which is why a model has to change ids)
    val plain = TurbulenceTestData.uniformFrame(FrameKind.Nowcast, valid.plusSeconds(900), Map(6000 -> 0.145))
    val expected = pixels(renderer.render(plain, None, 6000, z, x, y))
    lowNew shouldBe expected

    differ(VolumeSampler().volumeGzip(remapped, None, 24), VolumeSampler().volumeGzip(raw, None, 24))

    val grid = PackGrid(40.64, -73.78, 33.94, -118.41)
    val packRaw = FlightPack.encode(grid, PackSlab(raw, 100, 110))
    val packNew = FlightPack.encode(grid, PackSlab(remapped, 100, 110))
    differ(packNew, packRaw)
    // level 6000 (second pack level) is first row of each level block: delta coding makes it the raw code itself
    val perLevel = 10 * grid.cols
    val decoded = FlightPack.decode(packNew.clone(), 10, grid.cols)
    val decodedRaw = FlightPack.decode(packRaw.clone(), 10, grid.cols)
    val idx = FlightPack.levelsFt.indexOf(6000) * perLevel
    def codes(bytes: Array[Byte]): Set[Int] = Range(idx, idx + perLevel).map(k => bytes(k) & 0xff).toSet
    codes(decodedRaw) should contain(10)
    codes(decoded) should contain(29)
    codes(decoded) should not contain 10

    val store = new TurbulenceStore(model = Some(raiseLow))
    store.setNowcast(remapped)
    store.sample(39, -98, 6000, valid).edr shouldBe 0.145 +- 1e-9
    store.sample(39, -98, 40000, valid).edr shouldBe 0.05 +- 1e-9
  }

  test("edr-model-preview/edr-model-preview-redraws-everything: nowcast and forecast use their own tables") {
    val nowcast = raiseLow(uniform(FrameKind.Nowcast, Map(6000 -> 0.5)))
    val forecast = raiseLow(uniform(FrameKind.Forecast, Map(6000 -> 0.5)))
    nowcast.edrAt(39, -98, 6000) shouldBe 0.595 +- 1e-9
    forecast.edrAt(39, -98, 6000) shouldBe 0.7 +- 1e-9
  }
}
