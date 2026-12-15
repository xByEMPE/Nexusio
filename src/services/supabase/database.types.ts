
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "graphql_public": {
          Tables: {
            [_ in never]: never
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "graphql":
{ Args: { "extensions"?: Json,"operationName"?: string,"query"?: string,"variables"?: Json }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        },"public": {
          Tables: {
            "ai_runs": {
                  Row: {
                    "attempts": number,"capture_id": string,"findings_count": number,"last_error": string | null,"model": string,"model_version": string,"processed_at": string,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"capture_id": string,"findings_count"?: number,"last_error"?: string | null,"model": string,"model_version": string,"processed_at"?: string,"status": string
                  }
                  Update: {
                    "attempts"?: number,"capture_id"?: string,"findings_count"?: number,"last_error"?: string | null,"model"?: string,"model_version"?: string,"processed_at"?: string,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "ai_runs_capture_id_fkey"
      columns: ["capture_id"]
isOneToOne: true
      referencedRelation: "captures"
      referencedColumns: ["id"]
    }
                  ]
                },"assessment_requests": {
                  Row: {
                    "aircraft_models": string | null,"company": string,"consent_at": string,"country": string,"created_at": string,"email": string,"fleet_size": string,"full_name": string,"hosting": string,"id": string,"industry": string,"objectives": (string)[],"project_summary": string,"reference": string,"role_title": string,"services": (string)[],"source_ip_hash": string | null,"timeline": string,"trace_id": string | null,"triage_status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "aircraft_models"?: string | null,"company": string,"consent_at": string,"country": string,"created_at"?: string,"email": string,"fleet_size": string,"full_name": string,"hosting": string,"id"?: string,"industry": string,"objectives": (string)[],"project_summary": string,"reference"?: string,"role_title": string,"services": (string)[],"source_ip_hash"?: string | null,"timeline": string,"trace_id"?: string | null,"triage_status"?: string
                  }
                  Update: {
                    "aircraft_models"?: string | null,"company"?: string,"consent_at"?: string,"country"?: string,"created_at"?: string,"email"?: string,"fleet_size"?: string,"full_name"?: string,"hosting"?: string,"id"?: string,"industry"?: string,"objectives"?: (string)[],"project_summary"?: string,"reference"?: string,"role_title"?: string,"services"?: (string)[],"source_ip_hash"?: string | null,"timeline"?: string,"trace_id"?: string | null,"triage_status"?: string
                  }
                  Relationships: [
                    
                  ]
                },"assets": {
                  Row: {
                    "code": string | null,"created_at": string,"id": string,"kind": Database["public"]['Enums']["asset_kind"],"lat": number | null,"lon": number | null,"name": string,"organization_id": string,"site_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "code"?: string | null,"created_at"?: string,"id"?: string,"kind": Database["public"]['Enums']["asset_kind"],"lat"?: number | null,"lon"?: number | null,"name": string,"organization_id": string,"site_id": string,"updated_at"?: string
                  }
                  Update: {
                    "code"?: string | null,"created_at"?: string,"id"?: string,"kind"?: Database["public"]['Enums']["asset_kind"],"lat"?: number | null,"lon"?: number | null,"name"?: string,"organization_id"?: string,"site_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "assets_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "assets_site_id_fkey"
      columns: ["site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["id"]
    }
                  ]
                },"blade_captures": {
                  Row: {
                    "axis_confidence": Database["public"]['Enums']["confidence_level"] | null,"axis_image_deg": number | null,"axis_view_deg": number | null,"blade": Database["public"]['Enums']["blade_position"],"capture_id": string,"chord_length_mm": number | null,"face": Database["public"]['Enums']["blade_face"],"focal_px": number | null,"project_id": string,"radius_center_m": number | null,"radius_confidence": Database["public"]['Enums']["confidence_level"] | null,"sequence_direction": Database["public"]['Enums']["sequence_direction"]
                  }
                  ComputedFields: never
                  Insert: {
                    "axis_confidence"?: Database["public"]['Enums']["confidence_level"] | null,"axis_image_deg"?: number | null,"axis_view_deg"?: number | null,"blade": Database["public"]['Enums']["blade_position"],"capture_id": string,"chord_length_mm"?: number | null,"face": Database["public"]['Enums']["blade_face"],"focal_px"?: number | null,"project_id": string,"radius_center_m"?: number | null,"radius_confidence"?: Database["public"]['Enums']["confidence_level"] | null,"sequence_direction"?: Database["public"]['Enums']["sequence_direction"]
                  }
                  Update: {
                    "axis_confidence"?: Database["public"]['Enums']["confidence_level"] | null,"axis_image_deg"?: number | null,"axis_view_deg"?: number | null,"blade"?: Database["public"]['Enums']["blade_position"],"capture_id"?: string,"chord_length_mm"?: number | null,"face"?: Database["public"]['Enums']["blade_face"],"focal_px"?: number | null,"project_id"?: string,"radius_center_m"?: number | null,"radius_confidence"?: Database["public"]['Enums']["confidence_level"] | null,"sequence_direction"?: Database["public"]['Enums']["sequence_direction"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "blade_captures_capture_id_fkey"
      columns: ["capture_id"]
isOneToOne: true
      referencedRelation: "captures"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "blade_captures_project_id_fkey"
      columns: ["project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["id"]
    }
                  ]
                },"captures": {
                  Row: {
                    "alt_abs_m": number | null,"alt_rel_m": number | null,"camera_model": string | null,"captured_at": string | null,"created_at": string,"drone_model": string | null,"file_name": string,"gimbal_pitch_deg": number | null,"gimbal_roll_deg": number | null,"gimbal_yaw_deg": number | null,"gsd_confidence": Database["public"]['Enums']["confidence_level"] | null,"gsd_mm_px": number | null,"gsd_source": Database["public"]['Enums']["gsd_source"] | null,"height_px": number,"id": string,"inspection_id": string,"lat": number | null,"lon": number | null,"lrf_distance_m": number | null,"metadata": NonNullable<Json>,"original_path": string,"paired_capture_id": string | null,"preview_path": string | null,"project_id": string,"sequence_index": number | null,"sha256": string,"spectrum": Database["public"]['Enums']["spectrum"],"thumb_path": string | null,"updated_at": string,"width_px": number
                  }
                  ComputedFields: never
                  Insert: {
                    "alt_abs_m"?: number | null,"alt_rel_m"?: number | null,"camera_model"?: string | null,"captured_at"?: string | null,"created_at"?: string,"drone_model"?: string | null,"file_name": string,"gimbal_pitch_deg"?: number | null,"gimbal_roll_deg"?: number | null,"gimbal_yaw_deg"?: number | null,"gsd_confidence"?: Database["public"]['Enums']["confidence_level"] | null,"gsd_mm_px"?: number | null,"gsd_source"?: Database["public"]['Enums']["gsd_source"] | null,"height_px": number,"id"?: string,"inspection_id": string,"lat"?: number | null,"lon"?: number | null,"lrf_distance_m"?: number | null,"metadata"?: NonNullable<Json>,"original_path": string,"paired_capture_id"?: string | null,"preview_path"?: string | null,"project_id": string,"sequence_index"?: number | null,"sha256": string,"spectrum": Database["public"]['Enums']["spectrum"],"thumb_path"?: string | null,"updated_at"?: string,"width_px": number
                  }
                  Update: {
                    "alt_abs_m"?: number | null,"alt_rel_m"?: number | null,"camera_model"?: string | null,"captured_at"?: string | null,"created_at"?: string,"drone_model"?: string | null,"file_name"?: string,"gimbal_pitch_deg"?: number | null,"gimbal_roll_deg"?: number | null,"gimbal_yaw_deg"?: number | null,"gsd_confidence"?: Database["public"]['Enums']["confidence_level"] | null,"gsd_mm_px"?: number | null,"gsd_source"?: Database["public"]['Enums']["gsd_source"] | null,"height_px"?: number,"id"?: string,"inspection_id"?: string,"lat"?: number | null,"lon"?: number | null,"lrf_distance_m"?: number | null,"metadata"?: NonNullable<Json>,"original_path"?: string,"paired_capture_id"?: string | null,"preview_path"?: string | null,"project_id"?: string,"sequence_index"?: number | null,"sha256"?: string,"spectrum"?: Database["public"]['Enums']["spectrum"],"thumb_path"?: string | null,"updated_at"?: string,"width_px"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "captures_inspection_id_fkey"
      columns: ["inspection_id"]
isOneToOne: false
      referencedRelation: "inspections"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "captures_paired_capture_id_fkey"
      columns: ["paired_capture_id"]
isOneToOne: false
      referencedRelation: "captures"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "captures_project_id_fkey"
      columns: ["project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["id"]
    }
                  ]
                },"change_log": {
                  Row: {
                    "action": string,"actor_id": string | null,"at": string,"id": number,"new": Json | null,"old": Json | null,"project_id": string | null,"row_id": string,"table_name": string
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_id"?: string | null,"at"?: string,"id"?: never,"new"?: Json | null,"old"?: Json | null,"project_id"?: string | null,"row_id": string,"table_name": string
                  }
                  Update: {
                    "action"?: string,"actor_id"?: string | null,"at"?: string,"id"?: never,"new"?: Json | null,"old"?: Json | null,"project_id"?: string | null,"row_id"?: string,"table_name"?: string
                  }
                  Relationships: [
                    
                  ]
                },"comments": {
                  Row: {
                    "author_id": string,"author_name": string,"body": string,"created_at": string,"edited_at": string | null,"finding_id": string | null,"id": string,"inspection_id": string,"project_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "author_id"?: string,"author_name": string,"body": string,"created_at"?: string,"edited_at"?: string | null,"finding_id"?: string | null,"id"?: string,"inspection_id": string,"project_id": string
                  }
                  Update: {
                    "author_id"?: string,"author_name"?: string,"body"?: string,"created_at"?: string,"edited_at"?: string | null,"finding_id"?: string | null,"id"?: string,"inspection_id"?: string,"project_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "comments_author_id_fkey"
      columns: ["author_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "comments_finding_id_fkey"
      columns: ["finding_id"]
isOneToOne: false
      referencedRelation: "findings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "comments_inspection_id_fkey"
      columns: ["inspection_id"]
isOneToOne: false
      referencedRelation: "inspections"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "comments_project_id_fkey"
      columns: ["project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["id"]
    }
                  ]
                },"deletion_log": {
                  Row: {
                    "actor_id": string | null,"at": string,"bytes": number,"counts": NonNullable<Json>,"entity_id": string,"entity_type": string,"id": number,"kind": string,"name": string | null,"operation_id": string,"organization_id": string | null,"project_id": string | null,"reason": string | null,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"at"?: string,"bytes"?: number,"counts"?: NonNullable<Json>,"entity_id": string,"entity_type": string,"id"?: never,"kind": string,"name"?: string | null,"operation_id": string,"organization_id"?: string | null,"project_id"?: string | null,"reason"?: string | null,"status": string
                  }
                  Update: {
                    "actor_id"?: string | null,"at"?: string,"bytes"?: number,"counts"?: NonNullable<Json>,"entity_id"?: string,"entity_type"?: string,"id"?: never,"kind"?: string,"name"?: string | null,"operation_id"?: string,"organization_id"?: string | null,"project_id"?: string | null,"reason"?: string | null,"status"?: string
                  }
                  Relationships: [
                    
                  ]
                },"drone_models": {
                  Row: {
                    "aperture": string | null,"focal": string | null,"id": string,"manufacturer": string | null,"name": string,"name_key": string,"notes_en": string | null,"notes_es": string | null,"resolution_mp": number | null,"sensor": string | null,"shutter": string | null,"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "aperture"?: string | null,"focal"?: string | null,"id"?: string,"manufacturer"?: string | null,"name": string,"name_key"?: never,"notes_en"?: string | null,"notes_es"?: string | null,"resolution_mp"?: number | null,"sensor"?: string | null,"shutter"?: string | null,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "aperture"?: string | null,"focal"?: string | null,"id"?: string,"manufacturer"?: string | null,"name"?: string,"name_key"?: never,"notes_en"?: string | null,"notes_es"?: string | null,"resolution_mp"?: number | null,"sensor"?: string | null,"shutter"?: string | null,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "drone_models_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"finding_translations": {
                  Row: {
                    "finding_id": string,"language": string,"origin": string,"source_hash": string,"text": string,"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "finding_id": string,"language": string,"origin": string,"source_hash": string,"text": string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "finding_id"?: string,"language"?: string,"origin"?: string,"source_hash"?: string,"text"?: string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "finding_translations_finding_id_fkey"
      columns: ["finding_id"]
isOneToOne: false
      referencedRelation: "findings"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "finding_translations_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"finding_types": {
                  Row: {
                    "code": string,"domain": Database["public"]['Enums']["inspection_kind"],"id": string,"is_active": boolean,"label_en": string,"label_es": string
                  }
                  ComputedFields: never
                  Insert: {
                    "code": string,"domain": Database["public"]['Enums']["inspection_kind"],"id"?: string,"is_active"?: boolean,"label_en": string,"label_es": string
                  }
                  Update: {
                    "code"?: string,"domain"?: Database["public"]['Enums']["inspection_kind"],"id"?: string,"is_active"?: boolean,"label_en"?: string,"label_es"?: string
                  }
                  Relationships: [
                    
                  ]
                },"findings": {
                  Row: {
                    "ai_confidence": number | null,"ai_model": string | null,"ai_model_version": string | null,"ai_original": Json | null,"area_mm2": number | null,"capture_id": string | null,"client_reviewed_at": string | null,"client_reviewed_by": string | null,"corrected_at": string | null,"corrected_by": string | null,"created_at": string,"created_by": string | null,"delta_t_c": number | null,"gsd_mm_px_used": number | null,"id": string,"inspection_id": string,"length_mm": number | null,"max_temp_c": number | null,"mosaic_id": string | null,"notes": string | null,"project_id": string,"radius_end_m": number | null,"radius_m": number | null,"radius_start_m": number | null,"region": NonNullable<Json>,"severity": number,"source": Database["public"]['Enums']["finding_source"],"status": Database["public"]['Enums']["finding_status"],"type_id": string,"updated_at": string,"width_mm": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "ai_confidence"?: number | null,"ai_model"?: string | null,"ai_model_version"?: string | null,"ai_original"?: Json | null,"area_mm2"?: number | null,"capture_id"?: string | null,"client_reviewed_at"?: string | null,"client_reviewed_by"?: string | null,"corrected_at"?: string | null,"corrected_by"?: string | null,"created_at"?: string,"created_by"?: string | null,"delta_t_c"?: number | null,"gsd_mm_px_used"?: number | null,"id"?: string,"inspection_id": string,"length_mm"?: number | null,"max_temp_c"?: number | null,"mosaic_id"?: string | null,"notes"?: string | null,"project_id": string,"radius_end_m"?: number | null,"radius_m"?: number | null,"radius_start_m"?: number | null,"region": NonNullable<Json>,"severity": number,"source"?: Database["public"]['Enums']["finding_source"],"status"?: Database["public"]['Enums']["finding_status"],"type_id": string,"updated_at"?: string,"width_mm"?: number | null
                  }
                  Update: {
                    "ai_confidence"?: number | null,"ai_model"?: string | null,"ai_model_version"?: string | null,"ai_original"?: Json | null,"area_mm2"?: number | null,"capture_id"?: string | null,"client_reviewed_at"?: string | null,"client_reviewed_by"?: string | null,"corrected_at"?: string | null,"corrected_by"?: string | null,"created_at"?: string,"created_by"?: string | null,"delta_t_c"?: number | null,"gsd_mm_px_used"?: number | null,"id"?: string,"inspection_id"?: string,"length_mm"?: number | null,"max_temp_c"?: number | null,"mosaic_id"?: string | null,"notes"?: string | null,"project_id"?: string,"radius_end_m"?: number | null,"radius_m"?: number | null,"radius_start_m"?: number | null,"region"?: NonNullable<Json>,"severity"?: number,"source"?: Database["public"]['Enums']["finding_source"],"status"?: Database["public"]['Enums']["finding_status"],"type_id"?: string,"updated_at"?: string,"width_mm"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "findings_capture_id_fkey"
      columns: ["capture_id"]
isOneToOne: false
      referencedRelation: "captures"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "findings_client_reviewed_by_fkey"
      columns: ["client_reviewed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "findings_corrected_by_fkey"
      columns: ["corrected_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "findings_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "findings_inspection_id_fkey"
      columns: ["inspection_id"]
isOneToOne: false
      referencedRelation: "inspections"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "findings_mosaic_id_fkey"
      columns: ["mosaic_id"]
isOneToOne: false
      referencedRelation: "mosaics"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "findings_project_id_fkey"
      columns: ["project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "findings_type_id_fkey"
      columns: ["type_id"]
isOneToOne: false
      referencedRelation: "finding_types"
      referencedColumns: ["id"]
    }
                  ]
                },"inspection_reports": {
                  Row: {
                    "data_hash": string | null,"format": string,"generated_at": string | null,"generated_by": string | null,"generating_since": string | null,"id": string,"inspection_id": string,"language": string,"last_translate_attempt_at": string | null,"missing_images": number,"project_id": string,"report_code": string | null,"size_bytes": number | null,"storage_path": string | null,"untranslated_count": number
                  }
                  ComputedFields: never
                  Insert: {
                    "data_hash"?: string | null,"format": string,"generated_at"?: string | null,"generated_by"?: string | null,"generating_since"?: string | null,"id"?: string,"inspection_id": string,"language": string,"last_translate_attempt_at"?: string | null,"missing_images"?: number,"project_id": string,"report_code"?: string | null,"size_bytes"?: number | null,"storage_path"?: string | null,"untranslated_count"?: number
                  }
                  Update: {
                    "data_hash"?: string | null,"format"?: string,"generated_at"?: string | null,"generated_by"?: string | null,"generating_since"?: string | null,"id"?: string,"inspection_id"?: string,"language"?: string,"last_translate_attempt_at"?: string | null,"missing_images"?: number,"project_id"?: string,"report_code"?: string | null,"size_bytes"?: number | null,"storage_path"?: string | null,"untranslated_count"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "inspection_reports_inspection_id_fkey"
      columns: ["inspection_id"]
isOneToOne: false
      referencedRelation: "inspections"
      referencedColumns: ["id"]
    }
                  ]
                },"inspections": {
                  Row: {
                    "approved_at": string | null,"approved_by": string | null,"asset_id": string,"asset_lat": number | null,"asset_lon": number | null,"asset_position_source": string | null,"assistant_name": string | null,"blade_length_m": number | null,"created_at": string,"deleting_at": string | null,"drone_model": string | null,"id": string,"id_capture_id": string | null,"inspected_at": string | null,"kind": Database["public"]['Enums']["inspection_kind"],"method": string | null,"notes": string | null,"pilot_name": string | null,"project_id": string,"status": Database["public"]['Enums']["inspection_status"],"updated_at": string,"upload_closed_at": string | null,"upload_closed_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "approved_at"?: string | null,"approved_by"?: string | null,"asset_id": string,"asset_lat"?: number | null,"asset_lon"?: number | null,"asset_position_source"?: string | null,"assistant_name"?: string | null,"blade_length_m"?: number | null,"created_at"?: string,"deleting_at"?: string | null,"drone_model"?: string | null,"id"?: string,"id_capture_id"?: string | null,"inspected_at"?: string | null,"kind": Database["public"]['Enums']["inspection_kind"],"method"?: string | null,"notes"?: string | null,"pilot_name"?: string | null,"project_id": string,"status"?: Database["public"]['Enums']["inspection_status"],"updated_at"?: string,"upload_closed_at"?: string | null,"upload_closed_by"?: string | null
                  }
                  Update: {
                    "approved_at"?: string | null,"approved_by"?: string | null,"asset_id"?: string,"asset_lat"?: number | null,"asset_lon"?: number | null,"asset_position_source"?: string | null,"assistant_name"?: string | null,"blade_length_m"?: number | null,"created_at"?: string,"deleting_at"?: string | null,"drone_model"?: string | null,"id"?: string,"id_capture_id"?: string | null,"inspected_at"?: string | null,"kind"?: Database["public"]['Enums']["inspection_kind"],"method"?: string | null,"notes"?: string | null,"pilot_name"?: string | null,"project_id"?: string,"status"?: Database["public"]['Enums']["inspection_status"],"updated_at"?: string,"upload_closed_at"?: string | null,"upload_closed_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "inspections_approved_by_fkey"
      columns: ["approved_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inspections_asset_id_fkey"
      columns: ["asset_id"]
isOneToOne: false
      referencedRelation: "assets"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inspections_id_capture_fk"
      columns: ["id_capture_id"]
isOneToOne: false
      referencedRelation: "captures"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inspections_project_id_fkey"
      columns: ["project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inspections_upload_closed_by_fkey"
      columns: ["upload_closed_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"license_controllers": {
                  Row: {
                    "activated_at": string,"id": string,"install_id": string,"label": string | null,"last_seen_at": string | null,"license_id": string,"rc_serial": string,"revoked_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "activated_at"?: string,"id"?: string,"install_id": string,"label"?: string | null,"last_seen_at"?: string | null,"license_id": string,"rc_serial": string,"revoked_at"?: string | null
                  }
                  Update: {
                    "activated_at"?: string,"id"?: string,"install_id"?: string,"label"?: string | null,"last_seen_at"?: string | null,"license_id"?: string,"rc_serial"?: string,"revoked_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "license_controllers_license_id_fkey"
      columns: ["license_id"]
isOneToOne: false
      referencedRelation: "licenses"
      referencedColumns: ["id"]
    }
                  ]
                },"license_events": {
                  Row: {
                    "aircraft_serial": string | null,"anomaly": string | null,"asset_id": string | null,"at": string | null,"client_event_id": string,"lease_id": string | null,"license_id": string,"method": Database["public"]['Enums']["flight_method"] | null,"received_at": string,"type": string
                  }
                  ComputedFields: never
                  Insert: {
                    "aircraft_serial"?: string | null,"anomaly"?: string | null,"asset_id"?: string | null,"at"?: string | null,"client_event_id": string,"lease_id"?: string | null,"license_id": string,"method"?: Database["public"]['Enums']["flight_method"] | null,"received_at"?: string,"type": string
                  }
                  Update: {
                    "aircraft_serial"?: string | null,"anomaly"?: string | null,"asset_id"?: string | null,"at"?: string | null,"client_event_id"?: string,"lease_id"?: string | null,"license_id"?: string,"method"?: Database["public"]['Enums']["flight_method"] | null,"received_at"?: string,"type"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "license_events_lease_id_license_id_fkey"
      columns: ["lease_id","license_id"]
isOneToOne: false
      referencedRelation: "license_leases"
      referencedColumns: ["id","license_id"]
    },{
      foreignKeyName: "license_events_license_id_fkey"
      columns: ["license_id"]
isOneToOne: false
      referencedRelation: "licenses"
      referencedColumns: ["id"]
    }
                  ]
                },"license_leases": {
                  Row: {
                    "closed_at": string | null,"id": string,"install_id": string,"issued_at": string,"license_id": string,"permits": number,"rc_serial": string,"returned": number,"status": Database["public"]['Enums']["lease_status"]
                  }
                  ComputedFields: never
                  Insert: {
                    "closed_at"?: string | null,"id"?: string,"install_id": string,"issued_at"?: string,"license_id": string,"permits": number,"rc_serial": string,"returned"?: number,"status"?: Database["public"]['Enums']["lease_status"]
                  }
                  Update: {
                    "closed_at"?: string | null,"id"?: string,"install_id"?: string,"issued_at"?: string,"license_id"?: string,"permits"?: number,"rc_serial"?: string,"returned"?: number,"status"?: Database["public"]['Enums']["lease_status"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "license_leases_license_id_fkey"
      columns: ["license_id"]
isOneToOne: false
      referencedRelation: "licenses"
      referencedColumns: ["id"]
    }
                  ]
                },"license_usages": {
                  Row: {
                    "aircraft_serial": string | null,"asset_id": string,"completed_at": string | null,"confirmed_at": string | null,"id": string,"lease_id": string | null,"license_id": string,"method": Database["public"]['Enums']["flight_method"] | null,"overage": boolean,"project_id": string,"rc_serial": string | null,"reserved_at": string | null,"state": Database["public"]['Enums']["license_usage_state"]
                  }
                  ComputedFields: never
                  Insert: {
                    "aircraft_serial"?: string | null,"asset_id": string,"completed_at"?: string | null,"confirmed_at"?: string | null,"id"?: string,"lease_id"?: string | null,"license_id": string,"method"?: Database["public"]['Enums']["flight_method"] | null,"overage"?: boolean,"project_id": string,"rc_serial"?: string | null,"reserved_at"?: string | null,"state": Database["public"]['Enums']["license_usage_state"]
                  }
                  Update: {
                    "aircraft_serial"?: string | null,"asset_id"?: string,"completed_at"?: string | null,"confirmed_at"?: string | null,"id"?: string,"lease_id"?: string | null,"license_id"?: string,"method"?: Database["public"]['Enums']["flight_method"] | null,"overage"?: boolean,"project_id"?: string,"rc_serial"?: string | null,"reserved_at"?: string | null,"state"?: Database["public"]['Enums']["license_usage_state"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "license_usages_asset_id_fkey"
      columns: ["asset_id"]
isOneToOne: false
      referencedRelation: "assets"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "license_usages_lease_id_license_id_fkey"
      columns: ["lease_id","license_id"]
isOneToOne: false
      referencedRelation: "license_leases"
      referencedColumns: ["id","license_id"]
    },{
      foreignKeyName: "license_usages_license_id_fkey"
      columns: ["license_id"]
isOneToOne: false
      referencedRelation: "licenses"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "license_usages_project_id_fkey"
      columns: ["project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["id"]
    }
                  ]
                },"licenses": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"lease_size": number,"machines_total": number,"max_controllers": number,"package": Database["public"]['Enums']["license_package"],"project_id": string,"status": Database["public"]['Enums']["license_status"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"lease_size"?: number,"machines_total": number,"max_controllers": number,"package": Database["public"]['Enums']["license_package"],"project_id": string,"status"?: Database["public"]['Enums']["license_status"],"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"lease_size"?: number,"machines_total"?: number,"max_controllers"?: number,"package"?: Database["public"]['Enums']["license_package"],"project_id"?: string,"status"?: Database["public"]['Enums']["license_status"],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "licenses_project_id_fkey"
      columns: ["project_id"]
isOneToOne: true
      referencedRelation: "projects"
      referencedColumns: ["id"]
    }
                  ]
                },"mosaics": {
                  Row: {
                    "blade": Database["public"]['Enums']["blade_position"] | null,"blade_length_m": number | null,"calibrated_at": string | null,"calibrated_by": string | null,"created_at": string,"face": Database["public"]['Enums']["blade_face"] | null,"format": Database["public"]['Enums']["mosaic_format"],"height_px": number,"id": string,"inspection_id": string,"kind": Database["public"]['Enums']["mosaic_kind"],"mm_per_px": number | null,"path": string,"project_id": string,"root_at_top": boolean | null,"root_row_px": number | null,"spectrum": Database["public"]['Enums']["spectrum"],"tip_row_px": number | null,"updated_at": string,"width_px": number
                  }
                  ComputedFields: never
                  Insert: {
                    "blade"?: Database["public"]['Enums']["blade_position"] | null,"blade_length_m"?: number | null,"calibrated_at"?: string | null,"calibrated_by"?: string | null,"created_at"?: string,"face"?: Database["public"]['Enums']["blade_face"] | null,"format"?: Database["public"]['Enums']["mosaic_format"],"height_px": number,"id"?: string,"inspection_id": string,"kind": Database["public"]['Enums']["mosaic_kind"],"mm_per_px"?: number | null,"path": string,"project_id": string,"root_at_top"?: boolean | null,"root_row_px"?: number | null,"spectrum": Database["public"]['Enums']["spectrum"],"tip_row_px"?: number | null,"updated_at"?: string,"width_px": number
                  }
                  Update: {
                    "blade"?: Database["public"]['Enums']["blade_position"] | null,"blade_length_m"?: number | null,"calibrated_at"?: string | null,"calibrated_by"?: string | null,"created_at"?: string,"face"?: Database["public"]['Enums']["blade_face"] | null,"format"?: Database["public"]['Enums']["mosaic_format"],"height_px"?: number,"id"?: string,"inspection_id"?: string,"kind"?: Database["public"]['Enums']["mosaic_kind"],"mm_per_px"?: number | null,"path"?: string,"project_id"?: string,"root_at_top"?: boolean | null,"root_row_px"?: number | null,"spectrum"?: Database["public"]['Enums']["spectrum"],"tip_row_px"?: number | null,"updated_at"?: string,"width_px"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "mosaics_calibrated_by_fkey"
      columns: ["calibrated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "mosaics_inspection_id_fkey"
      columns: ["inspection_id"]
isOneToOne: false
      referencedRelation: "inspections"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "mosaics_project_id_fkey"
      columns: ["project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["id"]
    }
                  ]
                },"organization_members": {
                  Row: {
                    "created_at": string,"flies": boolean,"organization_id": string,"role": Database["public"]['Enums']["org_member_role"],"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"flies"?: boolean,"organization_id": string,"role": Database["public"]['Enums']["org_member_role"],"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"flies"?: boolean,"organization_id"?: string,"role"?: Database["public"]['Enums']["org_member_role"],"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "organization_members_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "organization_members_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"organizations": {
                  Row: {
                    "created_at": string,"id": string,"name": string,"service_mode": Database["public"]['Enums']["client_service_mode"],"slug": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"name": string,"service_mode"?: Database["public"]['Enums']["client_service_mode"],"slug": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"name"?: string,"service_mode"?: Database["public"]['Enums']["client_service_mode"],"slug"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"pilot_app_presence": {
                  Row: {
                    "device_model": string | null,"last_seen_at": string,"user_id": string,"version_code": number,"version_name": string
                  }
                  ComputedFields: never
                  Insert: {
                    "device_model"?: string | null,"last_seen_at": string,"user_id": string,"version_code": number,"version_name": string
                  }
                  Update: {
                    "device_model"?: string | null,"last_seen_at"?: string,"user_id"?: string,"version_code"?: number,"version_name"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pilot_app_presence_user_id_fkey"
      columns: ["user_id"]
isOneToOne: true
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"pilot_flight_logs": {
                  Row: {
                    "aircraft_serial": string | null,"asset_id": string | null,"id": string,"project_id": string | null,"received_at": string,"seconds": number,"source": string,"started_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "aircraft_serial"?: string | null,"asset_id"?: string | null,"id": string,"project_id"?: string | null,"received_at"?: string,"seconds": number,"source": string,"started_at": string,"user_id": string
                  }
                  Update: {
                    "aircraft_serial"?: string | null,"asset_id"?: string | null,"id"?: string,"project_id"?: string | null,"received_at"?: string,"seconds"?: number,"source"?: string,"started_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pilot_flight_logs_asset_id_fkey"
      columns: ["asset_id"]
isOneToOne: false
      referencedRelation: "assets"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pilot_flight_logs_project_id_fkey"
      columns: ["project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pilot_flight_logs_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"pilot_profiles": {
                  Row: {
                    "license_number": string | null,"updated_at": string,"updated_by": string | null,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "license_number"?: string | null,"updated_at"?: string,"updated_by"?: string | null,"user_id": string
                  }
                  Update: {
                    "license_number"?: string | null,"updated_at"?: string,"updated_by"?: string | null,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pilot_profiles_user_id_fkey"
      columns: ["user_id"]
isOneToOne: true
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"profiles": {
                  Row: {
                    "created_at": string,"email": string | null,"full_name": string | null,"id": string,"is_active": boolean,"platform_role": Database["public"]['Enums']["platform_role"] | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"email"?: string | null,"full_name"?: string | null,"id": string,"is_active"?: boolean,"platform_role"?: Database["public"]['Enums']["platform_role"] | null,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"email"?: string | null,"full_name"?: string | null,"id"?: string,"is_active"?: boolean,"platform_role"?: Database["public"]['Enums']["platform_role"] | null,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"project_assignments": {
                  Row: {
                    "assigned_at": string,"assigned_by": string | null,"project_id": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "assigned_at"?: string,"assigned_by"?: string | null,"project_id": string,"user_id": string
                  }
                  Update: {
                    "assigned_at"?: string,"assigned_by"?: string | null,"project_id"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_assignments_assigned_by_fkey"
      columns: ["assigned_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_assignments_project_id_fkey"
      columns: ["project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_assignments_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"project_sites": {
                  Row: {
                    "project_id": string,"site_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "project_id": string,"site_id": string
                  }
                  Update: {
                    "project_id"?: string,"site_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_sites_project_id_fkey"
      columns: ["project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_sites_site_id_fkey"
      columns: ["site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["id"]
    }
                  ]
                },"project_turbine_blades": {
                  Row: {
                    "asset_id": string,"blades": (Database["public"]['Enums']["blade_position"])[],"project_id": string,"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "asset_id": string,"blades": (Database["public"]['Enums']["blade_position"])[],"project_id": string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "asset_id"?: string,"blades"?: (Database["public"]['Enums']["blade_position"])[],"project_id"?: string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_turbine_blades_asset_id_fkey"
      columns: ["asset_id"]
isOneToOne: false
      referencedRelation: "assets"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_turbine_blades_project_id_fkey"
      columns: ["project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_turbine_blades_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"projects": {
                  Row: {
                    "code": string | null,"contacts": NonNullable<Json>,"created_at": string,"created_by": string | null,"default_assistant_name": string | null,"default_drone_model": string | null,"default_pilot_name": string | null,"end_date": string | null,"id": string,"name": string,"notes": string | null,"organization_id": string,"start_date": string | null,"status": Database["public"]['Enums']["project_status"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "code"?: string | null,"contacts"?: NonNullable<Json>,"created_at"?: string,"created_by"?: string | null,"default_assistant_name"?: string | null,"default_drone_model"?: string | null,"default_pilot_name"?: string | null,"end_date"?: string | null,"id"?: string,"name": string,"notes"?: string | null,"organization_id": string,"start_date"?: string | null,"status"?: Database["public"]['Enums']["project_status"],"updated_at"?: string
                  }
                  Update: {
                    "code"?: string | null,"contacts"?: NonNullable<Json>,"created_at"?: string,"created_by"?: string | null,"default_assistant_name"?: string | null,"default_drone_model"?: string | null,"default_pilot_name"?: string | null,"end_date"?: string | null,"id"?: string,"name"?: string,"notes"?: string | null,"organization_id"?: string,"start_date"?: string | null,"status"?: Database["public"]['Enums']["project_status"],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "projects_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "projects_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"report_downloads": {
                  Row: {
                    "data_hash": string | null,"downloaded_at": string,"format": string | null,"id": number,"inspection_id": string | null,"language": string | null,"project_id": string | null,"report_id": string | null,"user_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "data_hash"?: string | null,"downloaded_at"?: string,"format"?: string | null,"id"?: never,"inspection_id"?: string | null,"language"?: string | null,"project_id"?: string | null,"report_id"?: string | null,"user_id"?: string | null
                  }
                  Update: {
                    "data_hash"?: string | null,"downloaded_at"?: string,"format"?: string | null,"id"?: never,"inspection_id"?: string | null,"language"?: string | null,"project_id"?: string | null,"report_id"?: string | null,"user_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "report_downloads_report_id_fkey"
      columns: ["report_id"]
isOneToOne: false
      referencedRelation: "inspection_reports"
      referencedColumns: ["id"]
    }
                  ]
                },"report_settings": {
                  Row: {
                    "key": string,"updated_at": string,"value": NonNullable<Json>
                  }
                  ComputedFields: never
                  Insert: {
                    "key": string,"updated_at"?: string,"value": NonNullable<Json>
                  }
                  Update: {
                    "key"?: string,"updated_at"?: string,"value"?: NonNullable<Json>
                  }
                  Relationships: [
                    
                  ]
                },"sites": {
                  Row: {
                    "city": string | null,"created_at": string,"id": string,"kind": Database["public"]['Enums']["site_kind"],"lat": number | null,"lon": number | null,"name": string,"notes": string | null,"organization_id": string,"state": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "city"?: string | null,"created_at"?: string,"id"?: string,"kind": Database["public"]['Enums']["site_kind"],"lat"?: number | null,"lon"?: number | null,"name": string,"notes"?: string | null,"organization_id": string,"state"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "city"?: string | null,"created_at"?: string,"id"?: string,"kind"?: Database["public"]['Enums']["site_kind"],"lat"?: number | null,"lon"?: number | null,"name"?: string,"notes"?: string | null,"organization_id"?: string,"state"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "sites_organization_id_fkey"
      columns: ["organization_id"]
isOneToOne: false
      referencedRelation: "organizations"
      referencedColumns: ["id"]
    }
                  ]
                },"thermal_captures": {
                  Row: {
                    "ambient_temp_c": number | null,"capture_id": string,"distance_m": number | null,"emissivity": number | null,"humidity_pct": number | null,"matrix_path": string | null,"project_id": string,"reflected_temp_c": number | null,"t_max_c": number | null,"t_min_c": number | null,"temp_offset": number,"temp_scale": number
                  }
                  ComputedFields: never
                  Insert: {
                    "ambient_temp_c"?: number | null,"capture_id": string,"distance_m"?: number | null,"emissivity"?: number | null,"humidity_pct"?: number | null,"matrix_path"?: string | null,"project_id": string,"reflected_temp_c"?: number | null,"t_max_c"?: number | null,"t_min_c"?: number | null,"temp_offset"?: number,"temp_scale"?: number
                  }
                  Update: {
                    "ambient_temp_c"?: number | null,"capture_id"?: string,"distance_m"?: number | null,"emissivity"?: number | null,"humidity_pct"?: number | null,"matrix_path"?: string | null,"project_id"?: string,"reflected_temp_c"?: number | null,"t_max_c"?: number | null,"t_min_c"?: number | null,"temp_offset"?: number,"temp_scale"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "thermal_captures_capture_id_fkey"
      columns: ["capture_id"]
isOneToOne: true
      referencedRelation: "captures"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "thermal_captures_project_id_fkey"
      columns: ["project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["id"]
    }
                  ]
                },"translation_glossary": {
                  Row: {
                    "id": string,"kind": string,"notes": string | null,"source_es": string,"target_en": string,"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"kind"?: string,"notes"?: string | null,"source_es": string,"target_en": string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "id"?: string,"kind"?: string,"notes"?: string | null,"source_es"?: string,"target_en"?: string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "translation_glossary_updated_by_fkey"
      columns: ["updated_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"wind_turbine_specs": {
                  Row: {
                    "asset_id": string,"blade_length_m": number | null,"hub_height_m": number | null,"manufacturer": string | null,"model": string | null,"rotor_diameter_m": number | null,"wtgm": Json | null
                  }
                  ComputedFields: never
                  Insert: {
                    "asset_id": string,"blade_length_m"?: number | null,"hub_height_m"?: number | null,"manufacturer"?: string | null,"model"?: string | null,"rotor_diameter_m"?: number | null,"wtgm"?: Json | null
                  }
                  Update: {
                    "asset_id"?: string,"blade_length_m"?: number | null,"hub_height_m"?: number | null,"manufacturer"?: string | null,"model"?: string | null,"rotor_diameter_m"?: number | null,"wtgm"?: Json | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "wind_turbine_specs_asset_id_fkey"
      columns: ["asset_id"]
isOneToOne: true
      referencedRelation: "assets"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "admin_client_equipment":
{ Args: { "p_org": string }; Returns: Json
                           },
"admin_client_overview":
{ Args: { "p_org": string }; Returns: Json
                           },
"admin_client_pilots":
{ Args: { "p_org": string }; Returns: Json
                           },
"admin_delete_user":
{ Args: { "p_user_id": string }; Returns: Json
                           },
"admin_license_overview":
{ Args: { "p_project": string }; Returns: Json
                           },
"admin_restore_controller":
{ Args: { "p_controller": string }; Returns: undefined
                           },
"admin_revoke_controller":
{ Args: { "p_controller": string }; Returns: undefined
                           },
"ai_pending_captures":
{ Args: { "p_limit"?: number }; Returns: {
              "asset_id": string,"attempts": number,"blade": Database["public"]['Enums']["blade_position"],"capture_id": string,"face": Database["public"]['Enums']["blade_face"],"file_name": string,"gsd_mm_px": number,"height_px": number,"inspection_id": string,"inspection_kind": Database["public"]['Enums']["inspection_kind"],"original_path": string,"project_id": string,"radius_center_m": number,"width_px": number
            }[]
                           },
"ai_record_run":
{ Args: { "p_capture_id": string,"p_error"?: string,"p_manifest": Json,"p_model": string,"p_version": string }; Returns: Json
                           },
"ai_start_run":
{ Args: { "p_capture_id": string,"p_model": string,"p_version": string }; Returns: Json
                           },
"app_flight_projects":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"app_log_flight":
{ Args: { "p_entries": Json }; Returns: Json
                           },
"app_my_pilot_profile":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"app_project_turbines":
{ Args: { "p_project": string }; Returns: Json
                           },
"app_project_wtgm":
{ Args: { "p_project": string }; Returns: Json
                           },
"app_report_presence":
{ Args: { "p_device_model": string,"p_version_code": number,"p_version_name": string }; Returns: undefined
                           },
"app_turbine_wtgm":
{ Args: { "p_asset": string }; Returns: Json
                           },
"begin_inspection_delete":
{ Args: { "p_inspection_id": string,"p_reason"?: string }; Returns: string
                           },
"begin_scope_delete":
{ Args: { "p_id": string,"p_kind": string,"p_project_id"?: string,"p_reason"?: string }; Returns: (string)[]
                           },
"delete_project_row":
{ Args: { "p_project_id": string,"p_reason"?: string }; Returns: Json
                           },
"deletion_objects":
{ Args: { "p_inspection_id": string,"p_limit"?: number }; Returns: string[]
                           },
"deletion_preview":
{ Args: { "p_id": string,"p_kind": string,"p_project_id"?: string }; Returns: Json
                           },
"desktop_close_inspection":
{ Args: { "p_inspection": string }; Returns: Json
                           },
"desktop_open_inspection":
{ Args: { "p_asset": string,"p_inspection"?: string,"p_project": string }; Returns: Json
                           },
"desktop_project_turbines":
{ Args: { "p_project": string }; Returns: Json
                           },
"desktop_projects":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"desktop_save_position":
{ Args: { "p_inspection": string,"p_lat": number,"p_lon": number,"p_source": string }; Returns: undefined
                           },
"finish_inspection_delete":
{ Args: { "p_inspection_id": string }; Returns: Json
                           },
"ingest_manifest":
{ Args: { "p_manifest": Json }; Returns: Json
                           },
"license_release_forfeited":
{ Args: { "p_lease": string }; Returns: number
                           },
"license_release_reservation":
{ Args: { "p_usage": string }; Returns: undefined
                           },
"license_sync":
{ Args: { "p_install_id": string,"p_label"?: string,"p_project": string,"p_rc_serial": string,"p_report"?: Json }; Returns: Json
                           },
"mark_finding_reviewed":
{ Args: { "p_finding_id": string }; Returns: undefined
                           },
"portal_client_credits":
{ Args: { "p_org": string }; Returns: Json
                           },
"portal_client_equipment":
{ Args: { "p_org": string }; Returns: Json
                           },
"portal_client_pilots":
{ Args: { "p_org": string }; Returns: Json
                           },
"project_machine_cap":
{ Args: { "p": string }; Returns: number
                           },
"reopen_inspection_upload":
{ Args: { "p_inspection": string }; Returns: undefined
                           },
"report_access":
{ Args: { "p_inspection": string }; Returns: boolean
                           },
"set_turbine_required_blades":
{ Args: { "p_asset": string,"p_blades": (string)[],"p_project": string }; Returns: undefined
                           }
          }
          Enums: {
            "asset_kind": "wind_turbine"|"solar_block"|"transmission_tower"|"transmission_span","blade_face": "TE"|"PS"|"LE"|"SS","blade_position": "A"|"B"|"C","client_service_mode": "app_only"|"full_platform","confidence_level": "high"|"medium"|"low","finding_source": "ai"|"manual","finding_status": "detected"|"confirmed"|"dismissed","flight_method": "three_stop"|"one_stop","gsd_source": "lrf"|"altitude"|"focus"|"manual"|"mosaic_calibration","inspection_kind": "wind_blade"|"solar"|"transmission","inspection_status": "pending"|"captured"|"processing"|"in_review"|"approved","lease_status": "open"|"closed"|"forfeited","license_package": "a_three_stop"|"a_one_stop"|"b_integral","license_status": "active"|"suspended"|"finished","license_usage_state": "reserved"|"completed"|"confirmed","mosaic_format": "image"|"dzi","mosaic_kind": "blade_strip","org_member_role": "client_manager"|"client_viewer"|"client_pilot","platform_role": "admin"|"technician"|"service","project_status": "planned"|"in_field"|"processing"|"in_review"|"delivered"|"archived","sequence_direction": "root_to_tip"|"tip_to_root"|"unknown","site_kind": "wind_farm"|"solar_plant"|"transmission_line","spectrum": "rgb"|"thermal"
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "graphql_public": {
          Enums: {
            
          }
        },"public": {
          Enums: {
            "asset_kind": ["wind_turbine", "solar_block", "transmission_tower", "transmission_span"],"blade_face": ["TE", "PS", "LE", "SS"],"blade_position": ["A", "B", "C"],"client_service_mode": ["app_only", "full_platform"],"confidence_level": ["high", "medium", "low"],"finding_source": ["ai", "manual"],"finding_status": ["detected", "confirmed", "dismissed"],"flight_method": ["three_stop", "one_stop"],"gsd_source": ["lrf", "altitude", "focus", "manual", "mosaic_calibration"],"inspection_kind": ["wind_blade", "solar", "transmission"],"inspection_status": ["pending", "captured", "processing", "in_review", "approved"],"lease_status": ["open", "closed", "forfeited"],"license_package": ["a_three_stop", "a_one_stop", "b_integral"],"license_status": ["active", "suspended", "finished"],"license_usage_state": ["reserved", "completed", "confirmed"],"mosaic_format": ["image", "dzi"],"mosaic_kind": ["blade_strip"],"org_member_role": ["client_manager", "client_viewer", "client_pilot"],"platform_role": ["admin", "technician", "service"],"project_status": ["planned", "in_field", "processing", "in_review", "delivered", "archived"],"sequence_direction": ["root_to_tip", "tip_to_root", "unknown"],"site_kind": ["wind_farm", "solar_plant", "transmission_line"],"spectrum": ["rgb", "thermal"]
          }
        }
} as const
