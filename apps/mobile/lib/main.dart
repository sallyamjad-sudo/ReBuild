import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

const _apiBaseUrl = String.fromEnvironment(
  'REBUILD_API_BASE_URL',
  defaultValue: 'http://10.0.2.2:3004',
);

class ApiException implements Exception {
  const ApiException(this.message, {this.statusCode});
  final String message;
  final int? statusCode;
  bool get unauthorized => statusCode == 401;
  @override
  String toString() => message;
}

class Session {
  const Session({
    required this.token,
    required this.expiresAt,
    required this.user,
    required this.grants,
    required this.workspaces,
  });

  final String token;
  final DateTime expiresAt;
  final Map<String, dynamic> user;
  final List<Map<String, dynamic>> grants;
  final List<String> workspaces;
  bool get expired => !expiresAt.isAfter(DateTime.now());

  Map<String, dynamic> toJson() => {
    'token': token,
    'expiresAt': expiresAt.toIso8601String(),
    'user': user,
    'grants': grants,
    'workspaces': workspaces,
  };

  static Session fromJson(Map<String, dynamic> json) => Session(
    token: json['token'] as String,
    expiresAt: DateTime.parse(json['expiresAt'] as String),
    user: Map<String, dynamic>.from(json['user'] as Map),
    grants: (json['grants'] as List? ?? const [])
        .whereType<Map>()
        .map((value) => Map<String, dynamic>.from(value))
        .toList(),
    workspaces: (json['workspaces'] as List? ?? const [])
        .whereType<String>()
        .toList(),
  );

  bool has(String permission) => grants.any((grant) {
    if (grant['code'] != permission) return false;
    final expiry = grant['expiresAt'];
    return expiry == null ||
        DateTime.parse(expiry as String).isAfter(DateTime.now());
  });
}

abstract interface class SecureSessionStore {
  Future<String?> read();
  Future<void> write(String value);
  Future<void> clear();
}

class AndroidKeystoreSessionStore implements SecureSessionStore {
  static const _channel = MethodChannel('com.rebuild.mobile/session');
  @override
  Future<String?> read() => _channel.invokeMethod<String>('read');
  @override
  Future<void> write(String value) =>
      _channel.invokeMethod<void>('write', value);
  @override
  Future<void> clear() => _channel.invokeMethod<void>('clear');
}

class ApiResponse {
  const ApiResponse(this.statusCode, this.body);
  final int statusCode;
  final String body;
}

abstract interface class ApiTransport {
  Future<ApiResponse> send(
    Uri uri,
    String method,
    Map<String, String> headers,
    String? body,
  );
}

class IoApiTransport implements ApiTransport {
  IoApiTransport() : _client = HttpClient() {
    _client.connectionTimeout = const Duration(seconds: 12);
  }
  final HttpClient _client;

  @override
  Future<ApiResponse> send(
    Uri uri,
    String method,
    Map<String, String> headers,
    String? body,
  ) async {
    try {
      final request = await _client
          .openUrl(method, uri)
          .timeout(const Duration(seconds: 15));
      for (final entry in headers.entries) {
        request.headers.set(entry.key, entry.value);
      }
      if (body != null) request.write(body);
      final response = await request.close().timeout(
        const Duration(seconds: 20),
      );
      final text = await utf8.decoder.bind(response).join();
      return ApiResponse(response.statusCode, text);
    } on SocketException {
      throw const ApiException(
        'Cannot reach ReBuild. Check the API URL and network.',
      );
    } on TimeoutException {
      throw const ApiException('The ReBuild API request timed out.');
    } on HandshakeException {
      throw const ApiException(
        'Secure connection failed. Verify the HTTPS certificate.',
      );
    }
  }
}

class RebuildApi {
  RebuildApi({
    required this.store,
    ApiTransport? transport,
    String baseUrl = _apiBaseUrl,
  }) : _transport = transport ?? IoApiTransport(),
       _baseUrl = _validateBaseUrl(baseUrl);

  final SecureSessionStore store;
  final ApiTransport _transport;
  final String _baseUrl;
  Session? session;

  static String _validateBaseUrl(String value) {
    final uri = Uri.tryParse(value.trim());
    if (uri == null ||
        !uri.hasAuthority ||
        (uri.scheme != 'https' && uri.scheme != 'http')) {
      throw ArgumentError('REBUILD_API_BASE_URL must be an HTTP(S) origin.');
    }
    if (uri.scheme == 'http' &&
        uri.host != '10.0.2.2' &&
        uri.host != '127.0.0.1' &&
        uri.host != 'localhost') {
      throw ArgumentError(
        'Use HTTPS for a physical device or non-loopback API host.',
      );
    }
    return value.trim().replaceFirst(RegExp(r'/+$'), '');
  }

  Future<Session?> restore() async {
    try {
      final raw = await store.read();
      if (raw == null || raw.isEmpty) return null;
      final restored = Session.fromJson(
        jsonDecode(raw) as Map<String, dynamic>,
      );
      if (restored.expired) {
        await store.clear();
        return null;
      }
      session = restored;
      return restored;
    } on Object {
      await store.clear();
      return null;
    }
  }

  Future<Session> login(String email, String password) async {
    final response = await _send(
      '/auth/login',
      method: 'POST',
      body: {'email': email, 'password': password},
      authenticated: false,
    );
    if (response.statusCode != 200 && response.statusCode != 201) {
      throw _exception(response, sessionMayBeExpired: false);
    }
    final data = _decodeObject(response.body);
    final token = data['accessToken'];
    if (token is! String || token.isEmpty) {
      throw const ApiException(
        'Login response did not include a session token.',
      );
    }
    final expirySeconds = data['expiresIn'] is num
        ? (data['expiresIn'] as num).toInt()
        : 900;
    final rawUser = data['user'];
    final user = rawUser is Map
        ? Map<String, dynamic>.from(rawUser)
        : <String, dynamic>{};
    final workspacesResponse = await _send('/auth/workspaces', token: token);
    if (workspacesResponse.statusCode < 200 ||
        workspacesResponse.statusCode >= 300) {
      throw _exception(workspacesResponse);
    }
    final workspacesData = _decodeObject(workspacesResponse.body);
    final next = Session(
      token: token,
      expiresAt: DateTime.now().add(Duration(seconds: expirySeconds)),
      user: user,
      grants: (workspacesData['grants'] as List? ?? const [])
          .whereType<Map>()
          .map((row) => Map<String, dynamic>.from(row))
          .toList(),
      workspaces: (workspacesData['workspaces'] as List? ?? const [])
          .whereType<String>()
          .toList(),
    );
    session = next;
    try {
      await store.write(jsonEncode(next.toJson()));
    } on Object {
      session = null;
      throw const ApiException(
        'Secure session storage is unavailable on this device.',
      );
    }
    return next;
  }

  Future<void> logout() async {
    session = null;
    await store.clear();
  }

  Future<dynamic> get(String path) async {
    final response = await _send(path);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw _exception(response);
    }
    if (response.body.isEmpty) return null;
    return jsonDecode(response.body);
  }

  Future<dynamic> post(String path, Map<String, dynamic> body) async {
    final response = await _send(path, method: 'POST', body: body);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw _exception(response);
    }
    return response.body.isEmpty ? null : jsonDecode(response.body);
  }

  Future<ApiResponse> _send(
    String path, {
    String method = 'GET',
    Map<String, dynamic>? body,
    String? token,
    bool authenticated = true,
  }) async {
    final current = session;
    final accessToken = token ?? current?.token;
    if (authenticated && (current == null && token == null)) {
      throw const ApiException('Sign in is required.', statusCode: 401);
    }
    if (authenticated && token == null && current!.expired) {
      await logout();
      throw const ApiException(
        'Your session expired. Sign in again.',
        statusCode: 401,
      );
    }
    final headers = <String, String>{'accept': 'application/json'};
    if (body != null) headers['content-type'] = 'application/json';
    if (accessToken != null) headers['authorization'] = 'Bearer $accessToken';
    final response = await _transport.send(
      Uri.parse('$_baseUrl$path'),
      method,
      headers,
      body == null ? null : jsonEncode(body),
    );
    if (response.statusCode == 401 && authenticated) await logout();
    return response;
  }

  ApiException _exception(
    ApiResponse response, {
    bool sessionMayBeExpired = true,
  }) {
    var message = 'ReBuild returned HTTP ${response.statusCode}.';
    try {
      final body = _decodeObject(response.body);
      final text = body['message'];
      if (text is String) message = text;
      if (text is List) message = text.join(' ');
    } on Object {
      // Keep the status-based error when the server body is not JSON.
    }
    if (response.statusCode == 401 && sessionMayBeExpired) {
      message =
          'Your session expired or is no longer authorized. Sign in again.';
    }
    return ApiException(message, statusCode: response.statusCode);
  }
}

Map<String, dynamic> _decodeObject(String value) {
  final decoded = jsonDecode(value);
  if (decoded is! Map) {
    throw const ApiException(
      'The ReBuild API returned an unexpected response.',
    );
  }
  return Map<String, dynamic>.from(decoded);
}

List<Map<String, dynamic>> _rows(dynamic value) {
  final rows = value is List
      ? value
      : value is Map
      ? value['items']
      : null;
  if (rows is! List) return const [];
  return rows
      .whereType<Map>()
      .map((item) => Map<String, dynamic>.from(item))
      .toList();
}

String _newRequestKey() {
  final random = Random.secure();
  final bytes = List<int>.generate(16, (_) => random.nextInt(256));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  final hex = bytes
      .map((byte) => byte.toRadixString(16).padLeft(2, '0'))
      .join();
  return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
}

class DeviceLocationFix {
  const DeviceLocationFix({
    required this.latitude,
    required this.longitude,
    required this.accuracyMeters,
    required this.observedAt,
  });

  final double latitude;
  final double longitude;
  final double accuracyMeters;
  final DateTime observedAt;
}

class AndroidDeviceLocation {
  static const _channel = MethodChannel('com.rebuild.mobile/location');

  static Future<DeviceLocationFix> currentPosition() async {
    final result = await _channel.invokeMapMethod<String, dynamic>(
      'currentPosition',
    );
    if (result == null ||
        result['latitude'] is! num ||
        result['longitude'] is! num ||
        result['accuracyMeters'] is! num ||
        result['observedAt'] is! num) {
      throw const ApiException('Android did not return a valid GPS fix.');
    }
    return DeviceLocationFix(
      latitude: (result['latitude'] as num).toDouble(),
      longitude: (result['longitude'] as num).toDouble(),
      accuracyMeters: (result['accuracyMeters'] as num).toDouble(),
      observedAt: DateTime.fromMillisecondsSinceEpoch(
        (result['observedAt'] as num).toInt(),
      ),
    );
  }
}

class RebuildApp extends StatefulWidget {
  const RebuildApp({super.key, required this.api});
  final RebuildApi api;
  @override
  State<RebuildApp> createState() => _RebuildAppState();
}

class _RebuildAppState extends State<RebuildApp> {
  bool _ready = false;
  @override
  void initState() {
    super.initState();
    widget.api.restore().whenComplete(() {
      if (mounted) setState(() => _ready = true);
    });
  }

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'ReBuild',
    theme: ThemeData(
      colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xff0c6b57)),
      useMaterial3: true,
    ),
    home: !_ready
        ? const Scaffold(body: Center(child: CircularProgressIndicator()))
        : widget.api.session == null
        ? LoginPage(api: widget.api, onSignedIn: () => setState(() {}))
        : WorkspacePage(
            api: widget.api,
            onLogout: () async {
              await widget.api.logout();
              if (mounted) setState(() {});
            },
          ),
  );
}

class LoginPage extends StatefulWidget {
  const LoginPage({super.key, required this.api, required this.onSignedIn});
  final RebuildApi api;
  final VoidCallback onSignedIn;
  @override
  State<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends State<LoginPage> {
  final _email = TextEditingController();
  final _password = TextEditingController();
  bool _busy = false;
  String? _error;
  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.api.login(_email.text.trim(), _password.text);
      widget.onSignedIn();
    } on ApiException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 440),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Icon(
                  Icons.foundation,
                  size: 52,
                  color: Color(0xff0c6b57),
                ),
                const SizedBox(height: 12),
                Text(
                  'ReBuild',
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.headlineMedium
                      ?.copyWith(fontWeight: FontWeight.bold),
                ),
                const Text(
                  'Construction operations companion',
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 28),
                TextField(
                  controller: _email,
                  keyboardType: TextInputType.emailAddress,
                  textInputAction: TextInputAction.next,
                  decoration: const InputDecoration(
                    labelText: 'Email',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _password,
                  obscureText: true,
                  onSubmitted: (_) {
                    if (!_busy) _submit();
                  },
                  decoration: const InputDecoration(
                    labelText: 'Password',
                    border: OutlineInputBorder(),
                  ),
                ),
                if (_error != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: Text(
                      _error!,
                      style: TextStyle(
                        color: Theme.of(context).colorScheme.error,
                      ),
                    ),
                  ),
                const SizedBox(height: 16),
                FilledButton(
                  onPressed: _busy ? null : _submit,
                  child: _busy
                      ? const SizedBox.square(
                          dimension: 20,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Text('Sign in'),
                ),
                const SizedBox(height: 12),
                Text(
                  'API: ${Uri.parse(_apiBaseUrl).host}:${Uri.parse(_apiBaseUrl).port}',
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}

class WorkspacePage extends StatefulWidget {
  const WorkspacePage({super.key, required this.api, required this.onLogout});
  final RebuildApi api;
  final Future<void> Function() onLogout;
  @override
  State<WorkspacePage> createState() => _WorkspacePageState();
}

class _WorkspacePageState extends State<WorkspacePage> {
  int _index = 0;
  Map<String, dynamic>? _project;
  late final List<_NavItem> _items;
  @override
  void initState() {
    super.initState();
    final session = widget.api.session!;
    _items = [
      if (session.has('projects.read'))
        const _NavItem('Projects', Icons.apartment, 'projects'),
      if (session.has('projects.sites.read'))
        const _NavItem('Sites', Icons.location_on_outlined, 'sites'),
      if (session.has('inventory_stock.read'))
        const _NavItem('Inventory', Icons.inventory_2_outlined, 'inventory'),
      if (session.has('inventory_stock.read'))
        const _NavItem('Materials', Icons.category_outlined, 'materials'),
      if (session.has('transfer.drive'))
        const _NavItem('Driver', Icons.local_shipping_outlined, 'driver'),
      if (session.has('stock_movement.create'))
        const _NavItem('Receipts', Icons.move_to_inbox_outlined, 'receipts'),
      if (session.has('approval.request.read') ||
          session.has('analytics.read') ||
          session.has('projects.read'))
        const _NavItem('Inbox', Icons.notifications_none, 'notifications'),
      if (session.has('traceability.scan'))
        const _NavItem('Scan', Icons.qr_code_scanner, 'scan'),
    ];
    if (_items.isEmpty) {
      _items.add(const _NavItem('Workspace', Icons.info_outline, 'empty'));
    }
  }

  @override
  Widget build(BuildContext context) {
    final item = _items[_index];
    final user = widget.api.session!.user;
    final displayName = '${user['firstName'] ?? ''} ${user['lastName'] ?? ''}'
        .trim();
    return Scaffold(
      appBar: AppBar(
        title: Text(item.label),
        actions: [
          PopupMenuButton<String>(
            tooltip: 'Account',
            onSelected: (value) {
              if (value == 'logout') widget.onLogout();
            },
            itemBuilder: (_) => [
              PopupMenuItem<String>(
                enabled: false,
                value: 'profile',
                child: Text(
                  '${displayName.isEmpty ? user['email'] ?? 'User' : '$displayName\n${user['email'] ?? ''}'}\n'
                  'Workspaces: ${widget.api.session!.workspaces.isEmpty ? 'none' : widget.api.session!.workspaces.join(', ')}',
                ),
              ),
              const PopupMenuItem(value: 'logout', child: Text('Log out')),
            ],
          ),
        ],
      ),
      body: _page(item.key),
      bottomNavigationBar: _items.length < 2
          ? null
          : NavigationBar(
              selectedIndex: _index,
              onDestinationSelected: (value) => setState(() => _index = value),
              destinations: [
                for (final entry in _items)
                  NavigationDestination(
                    icon: Icon(entry.icon),
                    label: entry.label,
                  ),
              ],
            ),
    );
  }

  Widget _page(String key) => switch (key) {
    'projects' => _DataPage(
      api: widget.api,
      title: 'Authorized projects',
      path: '/projects?archived=false&page=1&pageSize=50',
      selectedProject: (row) => setState(() => _project = row),
      rowSubtitle: (row) => '${row['code'] ?? ''} · ${row['status'] ?? ''}',
    ),
    'sites' => _DataPage(
      api: widget.api,
      title: 'Authorized project sites',
      path:
          '/sites?page=1&pageSize=100${_project == null ? '' : '&projectId=${Uri.encodeQueryComponent('${_project!['id']}')}'}',
      emptyMessage: _project == null
          ? 'Choose a project from Projects first.'
          : 'No authorized sites were returned.',
    ),
    'inventory' => _DataPage(
      api: widget.api,
      title: 'Inventory stock',
      path:
          '/inventory/stock?page=1&pageSize=50${_project == null ? '' : '&projectId=${Uri.encodeQueryComponent('${_project!['id']}')}'}',
      rowSubtitle: (row) =>
          '${row['usableQuantity'] ?? row['quantity'] ?? '—'} ${row['unit'] ?? row['material']?['baseUnit'] ?? ''} · ${row['location']?['name'] ?? ''}',
      emptyMessage: 'Select a project or check your inventory scope.',
    ),
    'materials' => _DataPage(
      api: widget.api,
      title: 'Materials catalog',
      path: '/materials',
      rowSubtitle: (row) => '${row['code'] ?? ''} · ${row['baseUnit'] ?? ''}',
    ),
    'driver' => _DriverPage(api: widget.api),
    'receipts' => _InboundReceiptsPage(api: widget.api),
    'notifications' => _NotificationsPage(api: widget.api),
    'scan' => _ScanPage(api: widget.api),
    _ => const Center(
      child: Text('Your account has no mobile workspace permissions.'),
    ),
  };
}

class _NavItem {
  const _NavItem(this.label, this.icon, this.key);
  final String label;
  final IconData icon;
  final String key;
}

class _DataPage extends StatelessWidget {
  const _DataPage({
    required this.api,
    required this.title,
    required this.path,
    this.rowSubtitle,
    this.selectedProject,
    this.emptyMessage = 'No records were returned for your authorized scope.',
  });
  final RebuildApi api;
  final String title;
  final String path;
  final String Function(Map<String, dynamic>)? rowSubtitle;
  final ValueChanged<Map<String, dynamic>>? selectedProject;
  final String emptyMessage;
  @override
  Widget build(BuildContext context) => FutureBuilder<dynamic>(
    future: api.get(path),
    builder: (context, snapshot) {
      if (snapshot.connectionState != ConnectionState.done) {
        return const Center(child: CircularProgressIndicator());
      }
      if (snapshot.hasError) {
        return _ErrorView(
          error: snapshot.error!,
          onRetry: () => (context as Element).markNeedsBuild(),
        );
      }
      final rows = _rows(snapshot.data);
      if (rows.isEmpty) {
        return Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Text(emptyMessage, textAlign: TextAlign.center),
          ),
        );
      }
      return RefreshIndicator(
        onRefresh: () async {
          (context as Element).markNeedsBuild();
        },
        child: ListView.builder(
          padding: const EdgeInsets.all(12),
          itemCount: rows.length + 1,
          itemBuilder: (context, index) {
            if (index == 0) {
              return Padding(
                padding: const EdgeInsets.fromLTRB(4, 6, 4, 10),
                child: Text(
                  title,
                  style: Theme.of(context).textTheme.titleMedium,
                ),
              );
            }
            final row = rows[index - 1];
            final name =
                row['name'] ??
                row['title'] ??
                row['material']?['name'] ??
                row['code'] ??
                row['id'] ??
                'Record';
            final subtitle =
                rowSubtitle?.call(row) ??
                row['description'] ??
                row['status']?.toString() ??
                '';
            return Card(
              child: ListTile(
                title: Text('$name'),
                subtitle: Text('$subtitle'),
                trailing: selectedProject == null
                    ? null
                    : const Icon(Icons.chevron_right),
                onTap: selectedProject == null
                    ? null
                    : () => selectedProject!(row),
              ),
            );
          },
        ),
      );
    },
  );
}

class _DriverPage extends StatefulWidget {
  const _DriverPage({required this.api});
  final RebuildApi api;
  @override
  State<_DriverPage> createState() => _DriverPageState();
}

class _DriverPageState extends State<_DriverPage> {
  bool _reload = false;
  bool _busy = false;

  Future<void> _startTrip(String transferId) async {
    setState(() => _busy = true);
    try {
      await widget.api.post(
        '/transfer-logistics/driver/shipments/$transferId/start',
        {},
      );
      if (mounted) setState(() => _reload = !_reload);
    } on Object catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('$error')));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _shareGps(String transferId) async {
    setState(() => _busy = true);
    try {
      final fix = await AndroidDeviceLocation.currentPosition();
      await widget.api.post(
        '/transfer-logistics/transfers/$transferId/position',
        {
          'source': 'LIVE',
          'latitude': fix.latitude,
          'longitude': fix.longitude,
          'accuracyMeters': fix.accuracyMeters,
          'observedAt': fix.observedAt.toUtc().toIso8601String(),
        },
      );
      if (mounted) setState(() => _reload = !_reload);
    } on Object catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('$error')));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => FutureBuilder<dynamic>(
    key: ValueKey(_reload),
    future: widget.api.get('/transfer-logistics/driver/shipments'),
    builder: (context, snapshot) {
      if (snapshot.connectionState != ConnectionState.done) {
        return const Center(child: CircularProgressIndicator());
      }
      if (snapshot.hasError) {
        return _ErrorView(
          error: snapshot.error!,
          onRetry: () => setState(() => _reload = !_reload),
        );
      }
      final rows = _rows(snapshot.data);
      if (rows.isEmpty) {
        return const Center(
          child: Text('No shipments are assigned to this driver.'),
        );
      }
      return ListView(
        padding: const EdgeInsets.all(12),
        children: [
          for (final row in rows)
            Card(
              child: ListTile(
                title: Text(
                  '${row['reference'] ?? row['transferNumber'] ?? row['id']}',
                ),
                subtitle: Text(
                  '${row['status'] ?? ''} · ${row['source']?['name'] ?? ''} → ${row['destination']?['name'] ?? ''}\n'
                  '${row['material'] ?? ''} ${row['quantity'] ?? ''} ${row['unit'] ?? ''}',
                ),
                isThreeLine: true,
                trailing: switch (row['status']) {
                  'READY_TO_DISPATCH' => FilledButton(
                    onPressed: _busy ? null : () => _startTrip('${row['id']}'),
                    child: const Text('Start trip'),
                  ),
                  'IN_TRANSIT' => FilledButton.tonal(
                    onPressed: _busy ? null : () => _shareGps('${row['id']}'),
                    child: const Text('Send GPS location'),
                  ),
                  'ARRIVED' => const Chip(label: Text('Awaiting receipt')),
                  'COMPLETED' => const Chip(label: Text('Delivered')),
                  _ => null,
                },
              ),
            ),
        ],
      );
    },
  );
}

class _InboundReceiptsPage extends StatefulWidget {
  const _InboundReceiptsPage({required this.api});
  final RebuildApi api;

  @override
  State<_InboundReceiptsPage> createState() => _InboundReceiptsPageState();
}

class _InboundReceiptsPageState extends State<_InboundReceiptsPage> {
  bool _reload = false;

  Future<List<Map<String, dynamic>>> _pendingReceipts() async {
    final items = _rows(
      await widget.api.get('/transfer-logistics?page=1&pageSize=100'),
    );
    final workspaces = await Future.wait(
      items.map(
        (item) => widget.api.get(
          '/transfer-logistics/request-items/${Uri.encodeComponent('${item['id']}')}',
        ),
      ),
    );
    final candidates = <String, Map<String, dynamic>>{};
    for (final workspace in workspaces) {
      if (workspace is! Map) continue;
      for (final transfer in _rows(workspace['transfers'])) {
        if (transfer['id'] is String) {
          candidates[transfer['id'] as String] = transfer;
        }
      }
    }
    final details = await Future.wait(
      candidates.keys.map(
        (id) => widget.api.get('/transfer-logistics/transfers/$id'),
      ),
    );
    return details
        .whereType<Map>()
        .map((row) => Map<String, dynamic>.from(row))
        .where(
          (row) =>
              row['canReceive'] == true &&
              (row['status'] == 'ARRIVED' ||
                  row['status'] == 'PARTIALLY_RECEIVED'),
        )
        .toList();
  }

  Future<void> _receive(Map<String, dynamic> shipment) async {
    final usable = TextEditingController(
      text: '${shipment['inTransitQuantity'] ?? shipment['quantity'] ?? ''}',
    );
    final damaged = TextEditingController(text: '0');
    final notes = TextEditingController(text: 'Synthetic demo receipt');
    try {
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: const Text('Confirm shipment receipt'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text('${shipment['material'] ?? ''} ${shipment['unit'] ?? ''}'),
              TextField(
                controller: usable,
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                decoration: const InputDecoration(labelText: 'Usable quantity'),
              ),
              TextField(
                controller: damaged,
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                decoration: const InputDecoration(
                  labelText: 'Damaged quantity',
                ),
              ),
              TextField(
                controller: notes,
                decoration: const InputDecoration(labelText: 'Receipt notes'),
              ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(dialogContext, true),
              child: const Text('Confirm receipt'),
            ),
          ],
        ),
      );
      if (confirmed != true) return;
      await widget.api.post(
        '/transfer-logistics/transfers/${shipment['id']}/receipts',
        {
          'requestKey': _newRequestKey(),
          'usableQuantity': usable.text.trim(),
          'damagedQuantity': damaged.text.trim(),
          'notes': notes.text.trim(),
        },
      );
      if (mounted) {
        setState(() => _reload = !_reload);
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Receipt recorded successfully.')),
        );
      }
    } on Object catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('$error')));
      }
    } finally {
      usable.dispose();
      damaged.dispose();
      notes.dispose();
    }
  }

  @override
  Widget build(
    BuildContext context,
  ) => FutureBuilder<List<Map<String, dynamic>>>(
    key: ValueKey(_reload),
    future: _pendingReceipts(),
    builder: (context, snapshot) {
      if (snapshot.connectionState != ConnectionState.done) {
        return const Center(child: CircularProgressIndicator());
      }
      if (snapshot.hasError) {
        return _ErrorView(
          error: snapshot.error!,
          onRetry: () => setState(() => _reload = !_reload),
        );
      }
      final shipments = snapshot.data ?? const [];
      if (shipments.isEmpty) {
        return const Center(
          child: Text('No incoming shipments are awaiting receipt.'),
        );
      }
      return ListView(
        padding: const EdgeInsets.all(12),
        children: [
          for (final shipment in shipments)
            Card(
              child: ListTile(
                title: Text(
                  '${shipment['material'] ?? ''} · ${shipment['quantity'] ?? ''} ${shipment['unit'] ?? ''}',
                ),
                subtitle: Text(
                  '${shipment['status'] ?? ''} · ${shipment['destination']?['name'] ?? ''}\n${shipment['id']}',
                ),
                isThreeLine: true,
                trailing: FilledButton(
                  onPressed: () => _receive(shipment),
                  child: const Text('Receive'),
                ),
              ),
            ),
        ],
      );
    },
  );
}

class _NotificationsPage extends StatefulWidget {
  const _NotificationsPage({required this.api});
  final RebuildApi api;
  @override
  State<_NotificationsPage> createState() => _NotificationsPageState();
}

class _NotificationsPageState extends State<_NotificationsPage> {
  bool _reload = false;
  @override
  Widget build(BuildContext context) => FutureBuilder<dynamic>(
    key: ValueKey(_reload),
    future: widget.api.get('/notifications?page=1'),
    builder: (context, snapshot) {
      if (snapshot.connectionState != ConnectionState.done) {
        return const Center(child: CircularProgressIndicator());
      }
      if (snapshot.hasError) {
        return _ErrorView(
          error: snapshot.error!,
          onRetry: () => setState(() => _reload = !_reload),
        );
      }
      final rows = _rows(snapshot.data);
      if (rows.isEmpty) {
        return const Center(child: Text('Your notification inbox is empty.'));
      }
      return ListView(
        padding: const EdgeInsets.all(12),
        children: [
          for (final row in rows)
            Card(
              child: ListTile(
                title: Text(
                  '${row['title'] ?? row['eventType'] ?? 'Notification'}',
                ),
                subtitle: Text(
                  '${row['message'] ?? row['resourceType'] ?? ''}',
                ),
                leading: Icon(
                  row['readAt'] == null
                      ? Icons.mark_email_unread_outlined
                      : Icons.drafts_outlined,
                ),
              ),
            ),
        ],
      );
    },
  );
}

class _ScanPage extends StatefulWidget {
  const _ScanPage({required this.api});
  final RebuildApi api;
  @override
  State<_ScanPage> createState() => _ScanPageState();
}

class _ScanPageState extends State<_ScanPage> {
  final _payload = TextEditingController();
  bool _busy = false;
  String? _result;
  @override
  void dispose() {
    _payload.dispose();
    super.dispose();
  }

  String _requestKey() {
    final random = Random.secure();
    final bytes = List<int>.generate(16, (_) => random.nextInt(256));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    final hex = bytes
        .map((byte) => byte.toRadixString(16).padLeft(2, '0'))
        .join();
    return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
  }

  Future<void> _lookup() async {
    setState(() {
      _busy = true;
      _result = null;
    });
    try {
      final value = await widget.api.post('/traceability/scans', {
        'payload': _payload.text.trim(),
        'scanType': 'LOOKUP',
        'source': 'MANUAL',
        'requestKey': _requestKey(),
      });
      setState(
        () => _result = const JsonEncoder.withIndent('  ').convert(value),
      );
    } on Object catch (error) {
      setState(() => _result = '$error');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.all(20),
    children: [
      const Text(
        'Manual QR / barcode lookup',
        style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600),
      ),
      const SizedBox(height: 8),
      const Text(
        'Camera scanning is unavailable in this build. Pasted or typed identifiers are verified by the ReBuild API and your existing permissions.',
      ),
      const SizedBox(height: 16),
      TextField(
        controller: _payload,
        onChanged: (_) => setState(() {}),
        decoration: const InputDecoration(
          labelText: 'Traceability identifier',
          border: OutlineInputBorder(),
        ),
      ),
      const SizedBox(height: 12),
      FilledButton.icon(
        onPressed: _busy || _payload.text.trim().isEmpty ? null : _lookup,
        icon: const Icon(Icons.qr_code),
        label: _busy ? const Text('Checking…') : const Text('Look up'),
      ),
      if (_result != null)
        Padding(
          padding: const EdgeInsets.only(top: 16),
          child: SelectableText(_result!),
        ),
    ],
  );
}

class _ErrorView extends StatelessWidget {
  const _ErrorView({required this.error, required this.onRetry});
  final Object error;
  final VoidCallback onRetry;
  @override
  Widget build(BuildContext context) => Center(
    child: Padding(
      padding: const EdgeInsets.all(24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Icon(Icons.cloud_off_outlined, size: 40),
          const SizedBox(height: 12),
          Text('$error', textAlign: TextAlign.center),
          const SizedBox(height: 12),
          OutlinedButton(onPressed: onRetry, child: const Text('Retry')),
        ],
      ),
    ),
  );
}

void main() =>
    runApp(RebuildApp(api: RebuildApi(store: AndroidKeystoreSessionStore())));
