import 'package:flutter_test/flutter_test.dart';
import 'package:rebuild_mobile/main.dart';

class MemoryStore implements SecureSessionStore {
  String? value;
  int clears = 0;
  @override
  Future<String?> read() async => value;
  @override
  Future<void> write(String next) async => value = next;
  @override
  Future<void> clear() async {
    value = null;
    clears++;
  }
}

class FakeTransport implements ApiTransport {
  final Map<String, ApiResponse> responses = {};
  final List<(Uri, String, Map<String, String>, String?)> calls = [];
  @override
  Future<ApiResponse> send(
    Uri uri,
    String method,
    Map<String, String> headers,
    String? body,
  ) async {
    calls.add((uri, method, headers, body));
    return responses['$method ${uri.path}'] ??
        const ApiResponse(404, '{"message":"Not found"}');
  }
}

void main() {
  test(
    'login stores the actual bearer session and authorized workspaces',
    () async {
      final store = MemoryStore();
      final transport = FakeTransport()
        ..responses['POST /auth/login'] = const ApiResponse(
          201,
          '{"accessToken":"signed-token","expiresIn":900,"user":{"id":"user-1","email":"pm@example.invalid"}}',
        )
        ..responses['GET /auth/workspaces'] = const ApiResponse(
          200,
          '{"workspaces":["projects","inventory"],"grants":[{"code":"projects.read","companyId":"c","projectId":"p"}]}',
        )
        ..responses['GET /projects'] = const ApiResponse(
          200,
          '{"items":[{"id":"p","name":"Tower"}]}',
        );
      final api = RebuildApi(
        store: store,
        transport: transport,
        baseUrl: 'http://10.0.2.2:3004',
      );

      final session = await api.login(
        'pm@example.invalid',
        'synthetic-password',
      );
      final data = await api.get('/projects');

      expect(session.has('projects.read'), isTrue);
      expect(session.workspaces, ['projects', 'inventory']);
      expect((data as Map<String, dynamic>)['items'], hasLength(1));
      expect(transport.calls.last.$3['authorization'], 'Bearer signed-token');
      expect(store.value, contains('signed-token'));
    },
  );

  test(
    'invalid credentials surface the server error and do not persist a session',
    () async {
      final store = MemoryStore();
      final transport = FakeTransport()
        ..responses['POST /auth/login'] = const ApiResponse(
          401,
          '{"message":"Invalid credentials"}',
        );
      final api = RebuildApi(
        store: store,
        transport: transport,
        baseUrl: 'http://10.0.2.2:3004',
      );

      await expectLater(
        api.login('bad@example.invalid', 'wrong'),
        throwsA(
          isA<ApiException>().having(
            (error) => error.statusCode,
            'status',
            401,
          ),
        ),
      );
      expect(store.value, isNull);
    },
  );

  test('expired sessions are cleared before requests', () async {
    final store = MemoryStore()
      ..value =
          '{"token":"expired-token","expiresAt":"2020-01-01T00:00:00.000Z","user":{},"grants":[],"workspaces":[]}';
    final api = RebuildApi(
      store: store,
      transport: FakeTransport(),
      baseUrl: 'http://10.0.2.2:3004',
    );
    await api.restore();

    await expectLater(
      api.get('/projects'),
      throwsA(
        isA<ApiException>().having((error) => error.statusCode, 'status', 401),
      ),
    );
    expect(store.value, isNull);
    expect(store.clears, 1);
  });

  test('a server 401 clears the saved session', () async {
    final store = MemoryStore();
    final transport = FakeTransport()
      ..responses['POST /auth/login'] = const ApiResponse(
        200,
        '{"accessToken":"token","expiresIn":900,"user":{}}',
      )
      ..responses['GET /auth/workspaces'] = const ApiResponse(
        200,
        '{"workspaces":[],"grants":[]}',
      )
      ..responses['GET /projects'] = const ApiResponse(
        401,
        '{"message":"Unauthorized"}',
      );
    final api = RebuildApi(
      store: store,
      transport: transport,
      baseUrl: 'http://10.0.2.2:3004',
    );
    await api.login('driver@example.invalid', 'password');

    await expectLater(
      api.get('/projects'),
      throwsA(
        isA<ApiException>().having(
          (error) => error.unauthorized,
          'unauthorized',
          isTrue,
        ),
      ),
    );
    expect(api.session, isNull);
    expect(store.value, isNull);
  });

  test('plain HTTP to a physical-device host is rejected', () {
    expect(
      () => RebuildApi(
        store: MemoryStore(),
        transport: FakeTransport(),
        baseUrl: 'http://192.168.1.10:3004',
      ),
      throwsArgumentError,
    );
  });
}
