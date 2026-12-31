// 토큰도 인터넷도 없이 진짜 앱을 만져 보는 연습 화면. npm run dev 뒤 /dev/demo.html
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '../src/App'
import { CrashScreen } from '../src/CrashScreen'
import { ApiError, AuthError, NetworkError } from '../src/github/client'
import '../src/styles.css'
import { createFakeGitHub, type FakeFiles } from './fakeGitHub'

// 같은 주소의 진짜 앱과 저장소가 섞이지 않게 연습용 DB를 따로 쓴다
const openDatabase = indexedDB.open.bind(indexedDB)
indexedDB.open = (name, version) => openDatabase(`demo-${name}`, version)

const base = 'src/main/java/com/example/shop'

const lines = (...rows: string[]) => rows.join('\n') + '\n'

function javaClass(pkg: string, name: string, imports: string[], body: string[], annotation?: string, kind = 'class') {
  return lines(
    `package com.example.shop.${pkg};`,
    '',
    ...imports.map((i) => `import ${i};`),
    ...(imports.length ? [''] : []),
    ...(annotation ? [annotation] : []),
    `public ${kind} ${name} {`,
    ...body.map((row) => (row ? `    ${row}` : '')),
    '}',
  )
}

const files: FakeFiles = {
  'README.md': lines('# shop', '', '작은 주문 서버. `./gradlew bootRun`으로 띄운다.'),
  '.gitignore': lines('build/', '.gradle/', '*.log'),
  'build.gradle': lines(
    'plugins {',
    "    id 'java'",
    "    id 'org.springframework.boot' version '3.5.0'",
    '}',
    '',
    'dependencies {',
    "    implementation 'org.springframework.boot:spring-boot-starter-web'",
    "    implementation 'org.springframework.boot:spring-boot-starter-data-jpa'",
    "    runtimeOnly 'com.h2database:h2'",
    '}',
  ),
  'settings.gradle': lines("rootProject.name = 'shop'"),
  gradlew: { mode: '100755', content: lines('#!/bin/sh', 'exec java -jar gradle/wrapper/gradle-wrapper.jar "$@"') },
  'gradle/wrapper/gradle-wrapper.jar': new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]),
  // Windows에서 만든 파일이라 줄바꿈이 CRLF다
  'gradlew.bat': '@echo off\r\njava -jar gradle\\wrapper\\gradle-wrapper.jar %*\r\n',
  // 1MB가 넘어 열 수 없다
  'data/seed-orders.sql': "insert into orders (memo) values ('practice');\n".repeat(25_000),
  [`${base}/ShopApplication.java`]: javaClass(
    'config',
    'ShopApplication',
    ['org.springframework.boot.SpringApplication', 'org.springframework.boot.autoconfigure.SpringBootApplication'],
    ['public static void main(String[] args) {', '    SpringApplication.run(ShopApplication.class, args);', '}'],
    '@SpringBootApplication',
  ).replace('shop.config;', 'shop;'),
  [`${base}/config/WebConfig.java`]: javaClass(
    'config',
    'WebConfig',
    ['org.springframework.context.annotation.Configuration'],
    ['// 허용하는 출처는 배포할 때 바꾼다', 'static final String ALLOWED_ORIGIN = "http://localhost:3000";'],
    '@Configuration',
  ),
  [`${base}/order/controller/OrderController.java`]: javaClass(
    'order.controller',
    'OrderController',
    ['com.example.shop.order.service.OrderService', 'org.springframework.web.bind.annotation.*'],
    [
      'private final OrderService service;',
      '',
      'public OrderController(OrderService service) {',
      '    this.service = service;',
      '}',
      '',
      '@PostMapping',
      'public Long place(@RequestBody OrderRequest request) {',
      '    return service.place(request.productId(), request.quantity());',
      '}',
    ],
    '@RestController\n@RequestMapping("/api/orders")',
  ),
  [`${base}/order/controller/OrderRequest.java`]: lines(
    'package com.example.shop.order.controller;',
    '',
    'public record OrderRequest(Long productId, int quantity) {}',
  ),
  [`${base}/order/service/OrderService.java`]: javaClass(
    'order.service',
    'OrderService',
    ['com.example.shop.order.domain.Order', 'com.example.shop.order.repository.OrderRepository', 'org.springframework.stereotype.Service'],
    [
      'private final OrderRepository repository;',
      '',
      'public OrderService(OrderRepository repository) {',
      '    this.repository = repository;',
      '}',
      '',
      'public Long place(Long productId, int quantity) {',
      '    if (quantity < 1) {',
      '        throw new IllegalArgumentException("수량은 1개 이상이어야 해요. 받은 값: " + quantity + ", 상품 번호: " + productId);',
      '    }',
      '    return repository.save(new Order(productId, quantity)).getId();',
      '}',
    ],
    '@Service',
  ),
  [`${base}/order/repository/OrderRepository.java`]: javaClass(
    'order.repository',
    'OrderRepository extends JpaRepository<Order, Long>',
    ['com.example.shop.order.domain.Order', 'org.springframework.data.jpa.repository.JpaRepository'],
    [],
    undefined,
    'interface',
  ),
  [`${base}/order/domain/Order.java`]: javaClass(
    'order.domain',
    'Order',
    ['jakarta.persistence.*'],
    [
      '@Id',
      '@GeneratedValue',
      'private Long id;',
      'private Long productId;',
      'private int quantity;',
      '',
      'protected Order() {}',
      '',
      'public Order(Long productId, int quantity) {',
      '    this.productId = productId;',
      '    this.quantity = quantity;',
      '}',
      '',
      'public Long getId() {',
      '    return id;',
      '}',
    ],
    '@Entity\n@Table(name = "orders")',
  ),
  [`${base}/order/domain/OrderStatus.java`]: javaClass('order.domain', 'OrderStatus', [], ['PLACED, PAID, CANCELED'], undefined, 'enum'),
  [`${base}/product/controller/ProductController.java`]: javaClass(
    'product.controller',
    'ProductController',
    ['com.example.shop.product.service.ProductService', 'org.springframework.web.bind.annotation.*'],
    ['private final ProductService service;', '', 'public ProductController(ProductService service) {', '    this.service = service;', '}'],
    '@RestController',
  ),
  [`${base}/product/service/ProductService.java`]: javaClass(
    'product.service',
    'ProductService',
    ['org.springframework.stereotype.Service'],
    ['private static final int PAGE_SIZE = 20;'],
    '@Service',
  ),
  [`${base}/product/repository/ProductRepository.java`]: javaClass(
    'product.repository',
    'ProductRepository extends JpaRepository<Product, Long>',
    ['com.example.shop.product.domain.Product', 'org.springframework.data.jpa.repository.JpaRepository'],
    [],
    undefined,
    'interface',
  ),
  [`${base}/product/domain/Product.java`]: javaClass(
    'product.domain',
    'Product',
    ['jakarta.persistence.*'],
    ['@Id', '@GeneratedValue', 'private Long id;', 'private String name;', 'private int price;'],
    '@Entity',
  ),
  [`${base}/common/error/ErrorResponse.java`]: lines(
    'package com.example.shop.common.error;',
    '',
    'public record ErrorResponse(String message) {}',
  ),
  [`${base}/common/error/GlobalExceptionHandler.java`]: javaClass(
    'common.error',
    'GlobalExceptionHandler',
    ['org.springframework.web.bind.annotation.*'],
    ['@ExceptionHandler(IllegalArgumentException.class)', 'ErrorResponse badRequest(IllegalArgumentException e) {', '    return new ErrorResponse(e.getMessage());', '}'],
    '@RestControllerAdvice',
  ),
  'src/main/resources/application.yml': lines('spring:', '  datasource:', '    url: jdbc:h2:mem:shop', '  jpa:', '    open-in-view: false'),
  'src/main/resources/static/index.html': lines(
    '<!doctype html>',
    '<html lang="ko">',
    '  <head>',
    '    <link rel="stylesheet" href="style.css" />',
    '    <title>shop</title>',
    '  </head>',
    '  <body>',
    '    <h1>주문하기</h1>',
    '  </body>',
    '</html>',
  ),
  'src/main/resources/static/style.css': lines('body {', '  margin: 0 auto;', '  max-width: 40rem;', '  font-family: sans-serif;', '}'),
  'src/main/resources/static/favicon.ico': new Uint8Array([0, 0, 1, 0, 1, 0]),
  'src/test/java/com/example/shop/order/service/OrderServiceTest.java': javaClass(
    'order.service',
    'OrderServiceTest',
    ['org.junit.jupiter.api.Test'],
    ['@Test', 'void 수량이_0이면_주문할_수_없다() {', '}'],
  ),
}

const fake = createFakeGitHub({
  'practice/shop': { main: files, 'feature/coupon': { ...files, 'docs/coupon.md': '# 쿠폰\n' } },
  'practice/notes': { main: { 'README.md': '# notes\n' } },
})

// 콘솔에서 실패를 켠다: fakeGitHub.failWith(new fakeGitHubErrors.NetworkError())
Object.assign(window, { fakeGitHub: fake, fakeGitHubErrors: { ApiError, AuthError, NetworkError } })

// 콘솔에서 그리다가 죽게 한다: crashDrawing()
function Crash() {
  const [crashing, setCrashing] = useState(false)
  Object.assign(window, { crashDrawing: () => setCrashing(true) })
  if (crashing) throw new Error('연습용 오류')
  return null
}

function Demo() {
  const [noted, setNoted] = useState(false)
  return (
    <>
      {!noted && (
        <p
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            margin: 0,
            padding: '0 4px 0 16px',
            background: 'var(--paper)',
            color: 'var(--soft)',
            borderBottom: '1px solid var(--line)',
            font: '13px/1.5 var(--font-ui)',
          }}
        >
          <span style={{ flex: 1, wordBreak: 'keep-all' }}>연습 화면이에요. 깃허브에는 아무것도 가지 않아요.</span>
          <button type="button" style={{ minWidth: 44, minHeight: 44 }} onClick={() => setNoted(true)}>
            닫기
          </button>
        </p>
      )}
      <CrashScreen>
        <App makeGitHub={() => fake} />
        <Crash />
      </CrashScreen>
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Demo />
  </StrictMode>,
)
