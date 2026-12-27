/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.turbulence

import ucar.nc2.grib.grib2.Grib2RecordScanner
import ucar.unidata.io.RandomAccessFile

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.file.{Files, Path}
import scala.util.Using

/**
 * Synthetic multi-level GTG/GTGN files for the updater's tests: one real EDR message (one level of a GTG forecast),
 * repeated with each wanted altitude written into its product definition section.
 */
object GribFixtures {
  private lazy val message: Array[Byte] =
    getClass.getClassLoader.getResourceAsStream("grib/gtg-forecast-level.grib2").readAllBytes()

  /** The 51 levels of a GTGN or GTG file: 100 ft, then every 1,000 ft to 50,000 ft. */
  val allLevelsFt: Seq[Int] = 100 +: (1000 to 50000 by 1000)

  /** Offset of a section within a GRIB2 message (4 is the product definition). */
  private def section(bytes: Array[Byte], number: Int): Int = {
    val buffer = ByteBuffer.wrap(bytes)
    var at = 16
    while (bytes(at + 4) != number) at += buffer.getInt(at)
    at
  }

  private def atLevel(levelFt: Int): Array[Byte] = {
    val copy = message.clone()
    val at = section(copy, 4)
    copy(at + 23) = 0 // scale factor of the first fixed surface
    ByteBuffer.wrap(copy).putInt(at + 24, math.round(levelFt * 0.3048).toInt): Unit
    copy
  }

  def write(destination: Path, levelsFt: Seq[Int]): Unit = {
    val out = ByteArrayOutputStream()
    levelsFt.foreach(level => out.write(atLevel(level)))
    Files.write(destination, out.toByteArray): Unit
  }

  private lazy val gfsMessage: Array[Byte] =
    getClass.getClassLoader.getResourceAsStream("grib/gfs-field.grib2").readAllBytes()

  /**
   * A GFS file built from one real field (850 hPa wind): every wind and height on every pressure level is that field
   * plus a constant, so the shear between two levels is exactly the difference of their constants.
   */
  def writeGfs(destination: Path, u: Int => Double, v: Int => Double, height: Int => Double): Unit = {
    val out = ByteArrayOutputStream()
    // (GRIB parameter category, number, the constant added at each level)
    for ((category, number, added) <- Seq((2, 2, u), (2, 3, v), (3, 5, height))) {
      GfsTurbulence.pressureLevelsHpa.foreach { hPa =>
        val copy = gfsMessage.clone()
        val buffer = ByteBuffer.wrap(copy)
        val product = section(copy, 4)
        copy(product + 9) = category.toByte
        copy(product + 10) = number.toByte
        buffer.putInt(product + 24, hPa * 100): Unit
        // Data representation: values are (R + X * 2^E) / 10^D, so R carries the constant.
        val representation = section(copy, 5)
        val decimalScale = buffer.getShort(representation + 17).toInt
        val reference = buffer.getFloat(representation + 11)
        buffer.putFloat(
          representation + 11,
          (reference + added(hPa) * math.pow(10, decimalScale.toDouble)).toFloat
        ): Unit
        out.write(copy)
      }
    }
    Files.write(destination, out.toByteArray): Unit
  }

  /** The values of the field [[writeGfs]] builds on. */
  def gfsFieldValues(dir: Path): Array[Float] = {
    val file = dir.resolve("field.grib2")
    Files.write(file, gfsMessage): Unit
    Using.resource(new RandomAccessFile(file.toString, "r"))(raf => new Grib2RecordScanner(raf).next().readData(raf))
  }
}
