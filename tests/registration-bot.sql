-- Run against a disposable PostgreSQL database, after the registration migrations.
BEGIN;
SET LOCAL ROLE service_role;
INSERT INTO feishu_users(open_id,name) VALUES ('ou_SqlActor','Actor'),('ou_SqlMentor','Mentor');
DO $$
DECLARE r calendar_submission%ROWTYPE;
BEGIN
  ASSERT NOT has_table_privilege('anon','registration_notice','SELECT');
  ASSERT NOT has_function_privilege('authenticated','claim_registration_sync(uuid)','EXECUTE');
  INSERT INTO calendar_submission(request_key,applicant,mentor,hr,kind,start_ms,end_ms,submitted_ms,payload_hash,record_state,supabase_primary)
    VALUES(gen_random_uuid(),'ou_SqlActor','ou_SqlMentor','ou_SqlMentor','early',1,2,1,'fixture','created',true)
    RETURNING * INTO r;
  ASSERT (SELECT default_mentor_open_id='ou_SqlMentor' FROM feishu_users WHERE open_id=r.applicant);
  ASSERT (SELECT count(*)=1 FROM registration_notice WHERE submission_id=r.id);
  ASSERT (SELECT count(*)=1 FROM claim_registration_sync(r.id));
  ASSERT (SELECT count(*)=0 FROM claim_registration_sync(r.id));
  UPDATE calendar_submission SET revision=2,status='cancelled' WHERE id=r.id AND revision=1;
  ASSERT (SELECT count(*)=1 FROM registration_notice WHERE submission_id=r.id AND snapshot->>'status'='cancelled');
  INSERT INTO calendar_submission(request_key,applicant,mentor,hr,kind,start_ms,end_ms,submitted_ms,payload_hash,base_status_synced)
    VALUES(gen_random_uuid(),'ou_SqlActor','ou_SqlMentor','ou_SqlMentor','early',1,2,2,'legacy',false) RETURNING * INTO r;
  ASSERT NOT r.supabase_primary AND r.base_sync_state='failed';
  ASSERT (SELECT count(*)=0 FROM claim_registration_sync(r.id));
  UPDATE calendar_submission SET record_state='created', record_id='recLegacy' WHERE id=r.id;
  ASSERT (SELECT count(*)=0 FROM registration_notice WHERE submission_id=r.id);
  UPDATE calendar_submission SET base_status_synced=true WHERE id=r.id;
  ASSERT (SELECT base_sync_state='synced' FROM calendar_submission WHERE id=r.id);
END $$;
ROLLBACK;
