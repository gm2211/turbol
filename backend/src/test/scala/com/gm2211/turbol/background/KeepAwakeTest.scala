/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.background

import com.gm2211.turbol.util.BaseTest
import com.sun.net.httpserver.HttpServer

import java.net.InetSocketAddress
import java.util.concurrent.{ConcurrentLinkedQueue, CountDownLatch, TimeUnit}
import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

class KeepAwakeTest extends BaseTest {
  test("deployment/keep-awake-on-render: the backend keeps requesting its own public URL, through a failed ping too") {
    val paths = new ConcurrentLinkedQueue[String]()
    val pinged = new CountDownLatch(3)
    val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
    server.createContext(
      "/",
      exchange => {
        paths.add(exchange.getRequestURI.getPath)
        // The first ping fails, as while Render is restarting something in front.
        exchange.sendResponseHeaders(if (paths.size == 1) 500 else 200, -1)
        exchange.close()
        pinged.countDown()
      }
    )
    server.start()
    try {
      val url = s"http://127.0.0.1:${server.getAddress.getPort}/"
      val job = KeepAwake(url, every = 20.millis).run().start.unsafeRunSync()
      try pinged.await(10, TimeUnit.SECONDS) shouldBe true
      finally job.cancel.unsafeRunSync()
      paths.asScala.toSet shouldBe Set("/api/config")
    } finally server.stop(0)
  }
}
