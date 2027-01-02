import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:rebuild_mobile/main.dart';

const _apiBaseUrl = String.fromEnvironment(
  'REBUILD_API_BASE_URL',
  defaultValue: 'http://10.0.2.2:3001',
);
const _driverEmail = String.fromEnvironment('REBUILD_E2E_DRIVER_EMAIL');
const _driverPassword = String.fromEnvironment('REBUILD_E2E_DRIVER_PASSWORD');
const _inventoryEmail = String.fromEnvironment('REBUILD_E2E_INVENTORY_EMAIL');
const _inventoryPassword = String.fromEnvironment(
  'REBUILD_E2E_INVENTORY_PASSWORD',
);
const _transferId = String.fromEnvironment('REBUILD_E2E_TRANSFER_ID');

Future<void> _settle(WidgetTester tester) async {
  await tester.pumpAndSettle(
    const Duration(milliseconds: 100),
    EnginePhase.sendSemanticsUpdate,
    const Duration(seconds: 40),
  );
}

Future<void> _signIn(
  WidgetTester tester,
  RebuildApi api,
  String email,
  String password,
) async {
  await tester.pumpWidget(RebuildApp(api: api));
  await _settle(tester);
  await tester.enterText(find.byType(TextField).at(0), email);
  await tester.enterText(find.byType(TextField).at(1), password);
  final signIn = find.text('Sign in');
  await tester.ensureVisible(signIn);
  await tester.tap(signIn);
  await _settle(tester);
}

Future<Map<String, dynamic>> _waitForDriverDetailUpdate(
  WidgetTester tester,
  RebuildApi api,
  String transferId,
  String? previousUpdatedAt, {
  String? expectedStatus,
}) async {
  Map<String, dynamic>? latest;
  for (var attempt = 0; attempt < 30; attempt++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 500)),
    );
    await tester.pump();
    final detail = Map<String, dynamic>.from(
      await api.get('/transfer-logistics/driver/shipments/$transferId') as Map,
    );
    latest = detail;
    final tracking = Map<String, dynamic>.from(detail['tracking'] as Map);
    if (tracking['updatedAt'] != previousUpdatedAt &&
        (expectedStatus == null || detail['status'] == expectedStatus)) {
      return detail;
    }
    final snackbarText = tester
        .widgetList<Text>(
          find.descendant(
            of: find.byType(SnackBar),
            matching: find.byType(Text),
          ),
        )
        .map((text) => text.data)
        .whereType<String>()
        .join(' | ');
    if (snackbarText.isNotEmpty) {
      throw TestFailure('The driver GPS action failed: $snackbarText');
    }
  }
  final finalTracking = latest == null
      ? null
      : Map<String, dynamic>.from(latest['tracking'] as Map);
  throw TestFailure(
    'The driver shipment did not receive a fresh GPS update'
    '${expectedStatus == null ? '' : ' and reach $expectedStatus'}; '
    'status=${latest?['status']}, updatedAt=${finalTracking?['updatedAt']}',
  );
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets(
    'driver dispatches with live GPS and an authorized receiver records delivery',
    (tester) async {
      expect(_driverEmail, isNotEmpty);
      expect(_driverPassword, isNotEmpty);
      expect(_transferId, isNotEmpty);

      final store = AndroidKeystoreSessionStore();
      addTearDown(store.clear);
      await store.clear();
      final api = RebuildApi(store: store, baseUrl: _apiBaseUrl);

      await _signIn(tester, api, _driverEmail, _driverPassword);

      expect(find.text('Driver'), findsWidgets);
      final assignedResponse = await api.get(
        '/transfer-logistics/driver/shipments',
      );
      final assignedRows = assignedResponse is Map
          ? assignedResponse['items']
          : null;
      expect(assignedRows, isA<List>());
      final assigned = (assignedRows as List)
          .whereType<Map>()
          .map((row) => Map<String, dynamic>.from(row))
          .where((row) => row['id'] == _transferId)
          .toList();
      expect(
        assigned,
        isNotEmpty,
        reason: 'The supplied transfer is not assigned to the demo driver',
      );
      final shipment = assigned.single;
      final displayedReference =
          '${shipment['reference'] ?? shipment['transferNumber'] ?? _transferId}';
      expect(find.text(displayedReference), findsOneWidget);
      final detail = await api.get(
        '/transfer-logistics/driver/shipments/$_transferId',
      );
      expect(detail, isA<Map>());
      expect((detail as Map)['material'], isNotEmpty);
      expect((detail)['quantity'], isNotNull);
      var current = Map<String, dynamic>.from(detail);
      var currentStatus = current['status'] as String;
      expect(
        currentStatus,
        'READY_TO_DISPATCH',
        reason: 'The driver acceptance requires a fresh assigned shipment.',
      );
      await tester.tap(find.text('Start trip'));
      await _settle(tester);
      current = Map<String, dynamic>.from(
        await api.get('/transfer-logistics/driver/shipments/$_transferId')
            as Map,
      );
      currentStatus = current['status'] as String;
      expect(currentStatus, 'IN_TRANSIT');

      final forbiddenKey = '00000000-0000-4000-8000-000000000001';
      await expectLater(
        api.post('/transfer-logistics/transfers/$_transferId/receipts', {
          'requestKey': forbiddenKey,
          'usableQuantity': '1',
          'damagedQuantity': '0',
          'notes': 'Driver cannot receive inventory',
        }),
        throwsA(
          isA<ApiException>().having(
            (error) => error.statusCode,
            'HTTP status',
            404,
          ),
        ),
      );

      final beforeGps = await api.get(
        '/transfer-logistics/driver/shipments/$_transferId',
      ) as Map;
      final beforeGpsUpdatedAt =
          (beforeGps['tracking'] as Map<String, dynamic>)['updatedAt']
              as String?;
      await tester.tap(find.text('Send GPS location'));
      final firstGps = await _waitForDriverDetailUpdate(
        tester,
        api,
        _transferId,
        beforeGpsUpdatedAt,
        expectedStatus: 'IN_TRANSIT',
      );
      final firstGpsUpdatedAt =
          (firstGps['tracking'] as Map<String, dynamic>)['updatedAt']
              as String?;
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(seconds: 4)),
      );
      await tester.pump();
      await tester.tap(find.text('Send GPS location'));
      await _waitForDriverDetailUpdate(
        tester,
        api,
        _transferId,
        firstGpsUpdatedAt,
        expectedStatus: 'ARRIVED',
      );
      currentStatus = 'ARRIVED';
      await _settle(tester);
      expect(find.text('Awaiting receipt'), findsOneWidget);

      await expectLater(
        api.get(
          '/transfer-logistics/driver/shipments/00000000-0000-4000-8000-000000000000',
        ),
        throwsA(
          isA<ApiException>().having(
            (error) => error.statusCode,
            'HTTP status',
            404,
          ),
        ),
      );

      final persisted = await store.read();
      expect(persisted, isNotNull);
      final session = jsonDecode(persisted!) as Map<String, dynamic>;
      expect(session['token'], isA<String>());
      final restoredApi = RebuildApi(store: store, baseUrl: _apiBaseUrl);
      await tester.pumpWidget(RebuildApp(key: UniqueKey(), api: restoredApi));
      await _settle(tester);
      expect(restoredApi.session, isNotNull);
      await tester.tap(find.text('Driver').last);
      await _settle(tester);
      expect(find.text(displayedReference), findsOneWidget);

      await tester.tap(find.byTooltip('Account'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Log out'));
      await _settle(tester);
      expect(find.text('Sign in'), findsOneWidget);

      expect(_inventoryEmail, isNotEmpty);
      expect(_inventoryPassword, isNotEmpty);
      final receiverStore = AndroidKeystoreSessionStore();
      addTearDown(receiverStore.clear);
      await receiverStore.clear();
      final receiverApi = RebuildApi(
        store: receiverStore,
        baseUrl: _apiBaseUrl,
      );
      await _signIn(tester, receiverApi, _inventoryEmail, _inventoryPassword);
      expect(find.text('Receipts'), findsOneWidget);
      expect(currentStatus, 'ARRIVED');
      await tester.tap(find.text('Receipts').last);
      await _settle(tester);
      expect(find.textContaining(_transferId), findsOneWidget);
      await tester.tap(find.text('Receive').last);
      await _settle(tester);
      expect(find.text('Confirm shipment receipt'), findsOneWidget);
      await tester.tap(find.text('Confirm receipt'));
      await _settle(tester);

      final received = await receiverApi.get(
        '/transfer-logistics/transfers/$_transferId',
      ) as Map;
      expect(received['status'], 'COMPLETED');
      expect(received['canReceive'], isFalse);
      expect(received['receivedQuantity'], isNotNull);

      await store.write(
        jsonEncode(
          Session(
            token: 'expired-integration-session',
            expiresAt: DateTime.now().subtract(const Duration(seconds: 1)),
            user: const {},
            grants: const [],
            workspaces: const [],
          ).toJson(),
        ),
      );
      final expiredApi = RebuildApi(store: store, baseUrl: _apiBaseUrl);
      await tester.pumpWidget(RebuildApp(key: UniqueKey(), api: expiredApi));
      await _settle(tester);
      expect(find.text('Sign in'), findsOneWidget);
      expect(await store.read(), isNull);
    },
  );

  testWidgets(
    'inventory user sees only authorized projects, site, stock, and material catalog',
    (tester) async {
      expect(_inventoryEmail, isNotEmpty);
      expect(_inventoryPassword, isNotEmpty);
      final store = AndroidKeystoreSessionStore();
      addTearDown(store.clear);
      await store.clear();

      final api = RebuildApi(store: store, baseUrl: _apiBaseUrl);
      await _signIn(tester, api, _inventoryEmail, _inventoryPassword);

      expect(find.text('Authorized projects'), findsOneWidget);
      expect(find.textContaining('Residential Tower'), findsOneWidget);
      expect(find.text('Driver'), findsNothing);
      await tester.tap(find.textContaining('Residential Tower').first);
      await _settle(tester);

      await tester.tap(find.text('Sites').last);
      await _settle(tester);
      expect(find.text('Authorized project sites'), findsOneWidget);
      expect(find.textContaining('Residential Tower Site 1'), findsOneWidget);

      await tester.tap(find.text('Inventory').last);
      await _settle(tester);
      expect(find.text('Inventory stock'), findsOneWidget);
      expect(find.textContaining('No records were returned'), findsNothing);

      await tester.tap(find.text('Materials').last);
      await _settle(tester);
      expect(find.text('Materials catalog'), findsOneWidget);
      await tester.scrollUntilVisible(
        find.textContaining('STEEL-REBAR-12'),
        300,
      );
      expect(find.textContaining('STEEL-REBAR-12'), findsOneWidget);
    },
  );
}
