declare module "sonos" {
  export class Sonos {
    constructor(host: string, port?: number);
    playNotification(options: {
      uri: string;
      metadata?: string;
      onlyWhenPlaying?: boolean;
      volume?: number;
    }): Promise<boolean>;
    play(options?: string | { uri: string; metadata?: string }): Promise<boolean>;
    stop(): Promise<boolean>;
    pause(): Promise<boolean>;
    next(): Promise<boolean>;
    previous(): Promise<boolean>;
    getVolume(): Promise<number>;
    setVolume(volume: number): Promise<number | boolean>;
    getMuted(): Promise<boolean>;
    setMuted(muted: boolean): Promise<boolean>;
    getCurrentState(): Promise<string>;
    currentTrack(): Promise<{
      title?: string | null;
      artist?: string | null;
      album?: string | null;
      albumArtURI?: string | null;
      albumArtURL?: string | null;
      uri?: string | null;
      position?: number;
      duration?: number;
    }>;
    setAVTransportURI(
      options:
        | string
        | {
            uri: string;
            metadata?: string;
            onlySetUri?: boolean;
          },
    ): Promise<boolean>;
    getAllGroups(): Promise<
      Array<{
        Coordinator: string;
        Name: string;
        host: string;
        ZoneGroupMember: Array<{
          UUID: string;
          Location: string;
          ZoneName: string;
          Invisible?: string;
        }>;
      }>
    >;
    deviceDescription(): Promise<{
      roomName?: string;
      displayName?: string;
      modelName?: string;
      UDN?: string;
    }>;
    avTransportService(): {
      GetMediaInfo(): Promise<{
        CurrentURI?: string;
        CurrentURIMetaData?: string;
        NrTracks?: number;
      }>;
      GetPositionInfo(): Promise<{
        Track?: number;
        TrackURI?: string;
        RelTime?: string;
        TrackDuration?: string;
      }>;
      BecomeCoordinatorOfStandaloneGroup(): Promise<unknown>;
    };
  }

  export class DeviceDiscovery {
    constructor(options?: { timeout?: number });
    discover(callback: (device: SonosDevice) => void): void;
    on(event: "DeviceAvailable", callback: (device: SonosDevice) => void): this;
    destroy(): void;
  }

  export interface SonosDevice {
    host: string;
    port: number;
    getName(): Promise<string>;
    getZoneAttrs(): Promise<{ CurrentZoneName: string }>;
    getZoneInfo(): Promise<{ SerialNumber?: string; MACAddress?: string }>;
    deviceDescription(): Promise<{
      roomName?: string;
      displayName?: string;
      UDN?: string;
    }>;
    getAllGroups(): Promise<
      Array<{
        Coordinator: string;
        Name: string;
        host: string;
        ZoneGroupMember: Array<{
          UUID: string;
          Location: string;
          ZoneName: string;
          Invisible?: string;
        }>;
      }>
    >;
  }

  const AsyncDeviceDiscovery: {
    new (): {
      discover(): Promise<SonosDevice>;
      discoverMultiple(options?: { timeout?: number }): Promise<SonosDevice[]>;
    };
  };

  export { AsyncDeviceDiscovery };
}
