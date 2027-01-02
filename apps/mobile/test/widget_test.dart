import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rebuild_mobile/main.dart';

class _MemoryStore implements SecureSessionStore {
  String? value;
  @override
  Future<String?> read() async => value;
  @override
  Future<void> write(String next) async {
    value = next;
  }

  @override
  Future<void> clear() async {
    value = null;
  }
}

class _Transport implements ApiTransport {
  final Map<String, ApiResponse> responses = {};
  final List<String> calls = [];
  @override
  Future<ApiResponse> send(
    Uri uri,
    String method,
    Map<String, String> headers,
    String? body,
  ) async {
    calls.add('$method ${uri.path}');
    return responses['$method ${uri.path}'] ??
        const ApiResponse(404, '{"message":"Not found"}');
  }
}

void main() {
  testWidgets('invalid login is reported without opening a workspace', (
    tester,
  ) async {
    final transport = _Transport()
      ..responses['POST /auth/login'] = const ApiResponse(
        401,
        '{"message":"Invalid credentials"}',
      );
    final api = RebuildApi(
      store: _MemoryStore(),
      transport: transport,
      baseUrl: 'http://10.0.2.2:3004',
    );
    await tester.pumpWidget(RebuildApp(api: api));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).at(0), 'bad@example.invalid');
    await tester.enterText(find.byType(TextField).at(1), 'wrong');
    await tester.tap(find.text('Sign in'));
    await tester.pumpAndSettle();
    expect(find.text('Invalid credentials'), findsOneWidget);
    expect(find.text('Projects'), findsNothing);
  });

  testWidgets(
    'only authorized destinations appear and live project data is shown',
    (tester) async {
      final transport = _Transport()
        ..responses['POST /auth/login'] = const ApiResponse(
          201,
          '{"accessToken":"token","expiresIn":900,"user":{"id":"u","email":"pm@example.invalid","firstName":"Demo","lastName":"PM"}}',
        )
        ..responses['GET /auth/workspaces'] = const ApiResponse(
          200,
          '{"workspaces":["projects","inventory"],"grants":[{"code":"projects.read","companyId":"c","projectId":"p"},{"code":"projects.sites.read","companyId":"c","projectId":"p"}]}',
        )
        ..responses['GET /projects'] = const ApiResponse(
          200,
          '{"items":[{"id":"p","name":"Tower Project","code":"DEMO-TOWER","status":"ACTIVE"}],"total":1}',
        )
        ..responses['GET /sites'] = const ApiResponse(
          200,
          '{"items":[{"id":"s","name":"Tower Site","projectId":"p"}],"total":1}',
        );
      final api = RebuildApi(
        store: _MemoryStore(),
        transport: transport,
        baseUrl: 'http://10.0.2.2:3004',
      );
      await tester.pumpWidget(RebuildApp(api: api));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byType(TextField).at(0),
        'pm@example.invalid',
      );
      await tester.enterText(find.byType(TextField).at(1), 'test-password');
      await tester.tap(find.text('Sign in'));
      await tester.pumpAndSettle();
      expect(find.text('Tower Project'), findsOneWidget);
      expect(find.text('Driver'), findsNothing);
      expect(find.text('Scan'), findsNothing);
      expect(find.byIcon(Icons.location_on_outlined), findsOneWidget);
      await tester.tap(find.text('Tower Project').first);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Sites').last);
      await tester.pumpAndSettle();
      expect(find.text('Authorized project sites'), findsOneWidget);
      expect(find.text('Tower Site'), findsOneWidget);
      await tester.tap(find.byTooltip('Account'));
      await tester.pumpAndSettle();
      expect(
        find.textContaining('Workspaces: projects, inventory'),
        findsOneWidget,
      );
    },
  );

  testWidgets('driver can only start an assigned ready shipment', (
    tester,
  ) async {
    final transport = _Transport()
      ..responses['POST /auth/login'] = const ApiResponse(
        200,
        '{"accessToken":"driver-token","expiresIn":900,"user":{"id":"driver","email":"driver@example.invalid"}}',
      )
      ..responses['GET /auth/workspaces'] = const ApiResponse(
        200,
        '{"workspaces":["driver"],"grants":[{"code":"transfer.drive","companyId":"c","projectId":"p"}]}',
      )
      ..responses['GET /transfer-logistics/driver/shipments'] =
          const ApiResponse(
            200,
            '[{"id":"transfer-1","reference":"SYN-TRANSFER","status":"READY_TO_DISPATCH","source":{"name":"Tower warehouse"},"destination":{"name":"Commercial site"}}]',
          )
      ..responses['POST /transfer-logistics/driver/shipments/transfer-1/start'] =
          const ApiResponse(201, '{"status":"IN_TRANSIT"}');
    final api = RebuildApi(
      store: _MemoryStore(),
      transport: transport,
      baseUrl: 'http://10.0.2.2:3004',
    );
    await tester.pumpWidget(RebuildApp(api: api));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byType(TextField).at(0),
      'driver@example.invalid',
    );
    await tester.enterText(find.byType(TextField).at(1), 'test-password');
    await tester.tap(find.text('Sign in'));
    await tester.pumpAndSettle();
    expect(find.text('SYN-TRANSFER'), findsOneWidget);
    await tester.tap(find.text('Start trip'));
    await tester.pumpAndSettle();
    expect(
      transport.calls,
      contains('POST /transfer-logistics/driver/shipments/transfer-1/start'),
    );
  });

  testWidgets(
    'manual traceability lookup enables after entering an identifier',
    (tester) async {
      final transport = _Transport()
        ..responses['POST /auth/login'] = const ApiResponse(
          200,
          '{"accessToken":"scan-token","expiresIn":900,"user":{"id":"scanner","email":"scanner@example.invalid"}}',
        )
        ..responses['GET /auth/workspaces'] = const ApiResponse(
          200,
          '{"workspaces":["scan"],"grants":[{"code":"traceability.scan","companyId":"c","projectId":"p"}]}',
        )
        ..responses['POST /traceability/scans'] = const ApiResponse(
          201,
          '{"result":"MATCHED","message":"Synthetic stock found"}',
        );
      final api = RebuildApi(
        store: _MemoryStore(),
        transport: transport,
        baseUrl: 'http://10.0.2.2:3004',
      );

      await tester.pumpWidget(RebuildApp(api: api));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byType(TextField).at(0),
        'scanner@example.invalid',
      );
      await tester.enterText(
        find.byType(TextField).at(1),
        'synthetic-password',
      );
      await tester.tap(find.text('Sign in'));
      await tester.pumpAndSettle();

      final identifier = find.byType(TextField).first;
      final lookup = find.widgetWithText(FilledButton, 'Look up');
      expect(find.text('Manual QR / barcode lookup'), findsOneWidget);
      expect(tester.widget<FilledButton>(lookup).onPressed, isNull);

      await tester.enterText(identifier, 'RB10000000000000000000000000000000');
      await tester.pump();
      expect(tester.widget<FilledButton>(lookup).onPressed, isNotNull);

      await tester.tap(lookup);
      await tester.pumpAndSettle();
      expect(transport.calls, contains('POST /traceability/scans'));
      expect(find.textContaining('MATCHED'), findsOneWidget);
    },
  );
}
