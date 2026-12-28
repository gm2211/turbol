/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.live

import com.gm2211.turbol.util.BaseTest

import java.io.{BufferedReader, InputStreamReader}
import java.net.{InetAddress, ServerSocket}
import java.util.concurrent.ConcurrentLinkedQueue
import scala.jdk.CollectionConverters.*
import scala.util.Try

class LiveTrafficFallbackTest extends BaseTest {

  test(
    "follow-flight/follow-updates-delivered-promptly: with no adsb.lol request to spare, adsb.fi is asked at once, a second apart"
  ) {
    // A local stand-in proxy: it notes which host each request is for, and refuses it, so nothing leaves the machine.
    val asked = new ConcurrentLinkedQueue[(String, Long)]()
    val server = new ServerSocket(0, 50, InetAddress.getLoopbackAddress)
    val proxy = new Thread(() =>
      while (!server.isClosed)
        Try {
          val socket = server.accept()
          try {
            val line = new BufferedReader(new InputStreamReader(socket.getInputStream)).readLine()
            asked.add(line -> System.nanoTime())
            socket.getOutputStream.write("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n".getBytes)
          } finally socket.close()
        }: Unit
    )
    proxy.setDaemon(true)
    proxy.start()

    // The request bucket in front of adsb.lol.
    val throttle = Class
      .forName("com.gm2211.turbol.live.LiveTrafficClient$Throttle$")
      .getField("MODULE$")
      .get(null)
    val backOff = throttle.getClass.getDeclaredMethod("backOff", java.lang.Long.TYPE)
    backOff.setAccessible(true)
    val tokens = throttle.getClass.getDeclaredField("tokens")
    tokens.setAccessible(true)

    val previous = Seq("https.proxyHost", "https.proxyPort").map(k => k -> Option(System.getProperty(k)))
    System.setProperty("https.proxyHost", server.getInetAddress.getHostAddress)
    System.setProperty("https.proxyPort", server.getLocalPort.toString)
    def requests = asked.asScala.toSeq.filter(_._1.contains("adsb"))
    try {
      tokens.setDouble(throttle, 15.0)
      Try(LiveTrafficClient.byHex("ccc001"))
      requests.head._1 should startWith("CONNECT api.adsb.lol:443")

      asked.clear()
      backOff.invoke(throttle, java.lang.Long.valueOf(1L))
      val start = System.nanoTime()
      val calls = Seq("ccc002", "ccc003").map(hex => new Thread(() => Try(LiveTrafficClient.byHex(hex)): Unit))
      calls.foreach(_.start())
      calls.foreach(_.join(30000))
      val fi = requests.filter(_._1.startsWith("CONNECT opendata.adsb.fi:443")).map(_._2)
      requests.head._1 should startWith("CONNECT opendata.adsb.fi:443")
      // Asked without waiting for adsb.lol's next request slot (2.5 s away), and at most once a second.
      (fi.head - start) / 1000000 should be < 2000L
      fi.size should be >= 2
      (fi(1) - fi.head) / 1000000 should be >= 1000L
    } finally {
      previous.foreach {
        case (k, Some(v)) => System.setProperty(k, v)
        case (k, None) => System.clearProperty(k)
      }
      tokens.setDouble(throttle, 15.0)
      server.close()
    }
  }
}
