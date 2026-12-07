#pragma once
/**
 * @file ws_bridge.hpp
 * @brief WebSocket??? -- C++ SITL ? HTML5????
 *
 * ??:
 *   C++ SITL Manager ? TelemetrySnapshot ? JSON??? ? WebSocket ? HTML5??
 *   HTML5?? ? JSON?? ? WebSocket ? C++ ? MsgRcInput ? SITL
 *
 * ??:libwebsocket ? ?????
 * ????:HTTP + SSE ??(?C++17,?????)
 *          + HTTP POST ??????
 *
 * ????:??????WebSocket(?libwebsocket?uWebSockets)
 */

#include "../../include/flyteos_types.hpp"
#include "../sitl/sitl_manager.hpp"
#include <string>
#include <thread>
#include <atomic>
#include <cstdio>
#include <cstring>
#include <functional>

// ?????
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <unistd.h>
#include <sys/select.h>

namespace FlyteOS::Bridge {

class WSBridge {
public:
    struct Config {
        int  port           = 8765;
        int  broadcast_hz   = 20;     // ??????
        bool verbose        = false;
        // geo_origin: NED?WGS84 ???????(?????????)
        f64  origin_lat_deg = 0.0;
        f64  origin_lon_deg = 0.0;
        f64  origin_alt_msl_m = 0.0;
        f64  geoid_offset_m = 0.0;    // ?????,???????
    };

    explicit WSBridge(Config cfg);
    WSBridge() : WSBridge(Config{}) {}
    ~WSBridge();

    /// ??????(???????)
    bool start(Sim::SITLManager* sitl);

    /// ??
    void stop();

    bool isRunning() const { return running_; }

private:
    Config cfg_;
    Sim::SITLManager* sitl_ = nullptr;
    std::atomic<bool> running_{false};
    std::thread server_thread_;
    int server_fd_ = -1;

    // HTTP??????
    void serverLoop();

    // ??HTTP??
    std::string handleRequest(const std::string& request);

    // ????????JSON
    std::string telemetryToJson(const Sim::SITLManager::TelemetrySnapshot& snap);

    // ??????
    Bus::MsgRcInput parseRcInput(const std::string& body);

    // HTTP????
    std::string httpResponse(int code, const std::string& content_type,
                              const std::string& body);
    std::string corsHeaders();
};

} // namespace FlyteOS::Bridge
