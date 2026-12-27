/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.turbulence

import cats.effect.IO
import com.gm2211.turbol.endpoints.TurbulenceEndpoint
import com.gm2211.turbol.util.BaseTest
import io.circe.parser.parse
import org.http4s.{Method, Request, Uri}

import java.nio.file.{Files, Paths}

class CategoriesTest extends BaseTest {
  import TurbulenceCategory.*

  test("categories/medium-thresholds-calibrated: Light 0.12, Moderate 0.14, Severe 0.44, Extreme 0.79") {
    val medium = AircraftResponse.medium
    Seq(
      (0.119, Smooth),
      (0.12, Light),
      (0.139, Light),
      (0.14, Moderate),
      (0.439, Moderate),
      (0.44, Severe),
      (0.789, Severe),
      (0.79, Extreme)
    ).foreach { case (edr, category) => Thresholds.classify(edr, medium) shouldBe category }
  }

  test("categories/class-specific-thresholds: unknown types feel EDR times 1.25, 1.0 or 0.8 by class") {
    Seq(AircraftClass.Light -> 1.25, AircraftClass.Medium -> 1.0, AircraftClass.Heavy -> 0.8).foreach {
      case (aircraftClass, factor) =>
        val aircraft = AircraftResponse.forClass(aircraftClass)
        aircraft.factor shouldBe factor
        Thresholds.classify(0.141 / factor, aircraft) shouldBe Moderate
        Thresholds.classify(0.139 / factor, aircraft) shouldBe Light
    }
  }

  test("categories/class-specific-thresholds: status reports the medium thresholds divided by the factors") {
    val app = TurbulenceEndpoint(new TurbulenceStore, TileRenderer(), VolumeSampler()).routes.orNotFound
    val body = app.run(Request[IO](Method.GET, Uri.unsafeFromString("/status"))).flatMap(_.as[String]).unsafeRunSync()
    val thresholds = parse(body).toOption.get.hcursor.downField("thresholds")
    Seq("Light" -> 1.25, "Medium" -> 1.0, "Heavy" -> 0.8).foreach { case (name, factor) =>
      Seq("light" -> 0.12, "moderate" -> 0.14, "severe" -> 0.44, "extreme" -> 0.79).foreach { case (key, medium) =>
        thresholds.downField(name).get[Double](key).toOption.get shouldBe medium / factor +- 1e-9
      }
    }
  }

  test("categories/wing-loading-response: the documented examples against the A320") {
    Seq(
      "B744" -> 0.74,
      "B77W" -> 0.81,
      "A320" -> 1.0,
      "B738" -> 1.0,
      "E190" -> 1.10,
      "CL35" -> 1.69,
      "C172" -> 1.81
    ).foreach { case (code, factor) =>
      withClue(code)(AircraftResponse.fromAdsb(None, Some(code)).factor shouldBe factor +- 0.005)
    }
  }

  test("categories/aircraft-class-from-adsb: wide-bodies and category A5 are Heavy") {
    AircraftClass.fromAdsb(Some("A5"), None) shouldBe AircraftClass.Heavy
    Seq("A306", "A30B", "A310", "A333", "A343", "A359", "A388", "B744", "B763", "B772", "B789", "DC10", "MD11", "IL96")
      .foreach(t => withClue(t)(AircraftClass.fromAdsb(None, Some(t)) shouldBe AircraftClass.Heavy))
  }

  test("categories/aircraft-class-from-adsb: A1, A2 and light types are Light, everything else Medium") {
    Seq("A1", "A2").foreach(c => AircraftClass.fromAdsb(Some(c), None) shouldBe AircraftClass.Light)
    Seq("C172", "C208", "PC12", "SR22", "BE58", "DHC6", "C25A", "C525", "C68A", "E55P", "c172")
      .foreach(t => withClue(t)(AircraftClass.fromAdsb(None, Some(t)) shouldBe AircraftClass.Light))
    Seq("A318", "A319", "A320", "A321", "B738", "B752", "E190", "CRJ9", "AT76")
      .foreach(t => withClue(t)(AircraftClass.fromAdsb(Some("A3"), Some(t)) shouldBe AircraftClass.Medium))
    AircraftClass.fromAdsb(None, None) shouldBe AircraftClass.Medium
  }

  /** The colours the frontend's route lines, profiles, legends and 3D view draw from (`categoryColors`). */
  private lazy val frontendColours: Map[String, Int] = {
    val cwd = Paths.get(sys.props.getOrElse("user.dir", ".")).toAbsolutePath
    val file = Seq(cwd, cwd.getParent).map(_.resolve("frontend/src/api/turbulence.ts")).find(Files.exists(_)).get
    val source = Files.readString(file)
    val block = source.substring(source.indexOf("export const categoryColors"))
    "(\\w+): '#([0-9a-f]{6})'".r
      .findAllMatchIn(block.substring(0, block.indexOf('}')))
      .map(m => m.group(1) -> Integer.parseInt(m.group(2), 16))
      .toMap
  }

  test("categories/consistent-category-colours: map tiles use the colour the frontend uses for each category") {
    val renderer = TileRenderer()
    Seq("Smooth" -> 0.05, "Light" -> 0.13, "Moderate" -> 0.3, "Severe" -> 0.6, "Extreme" -> 0.9).foreach {
      case (name, edr) =>
        Thresholds.classify(edr).toString shouldBe name
        withClue(name)((renderer.colour(edr) & 0xffffff) shouldBe frontendColours(name))
    }
  }

  test("categories/consistent-category-colours: green, lime green, orange, red and purple") {
    frontendColours("Smooth") shouldBe 0x16a34a
    frontendColours("Light") shouldBe 0x84cc16
    frontendColours("Moderate") shouldBe 0xf97316
    frontendColours("Severe") shouldBe 0xdc2626
    frontendColours("Extreme") shouldBe 0x9333ea
  }
}
