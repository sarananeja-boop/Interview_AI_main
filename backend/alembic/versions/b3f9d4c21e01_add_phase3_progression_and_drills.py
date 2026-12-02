"""Add Phase 3 progression, question history, and drill attempt tables

Revision ID: b3f9d4c21e01
Revises: a8c4e91f02b3
Create Date: 2026-12-02 19:38:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers
revision: str = "b3f9d4c21e01"
down_revision: Union[str, None] = "a8c4e91f02b3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    existing_tables = set(inspector.get_table_names())

    if "candidate_skill_state" not in existing_tables:
        op.create_table(
            "candidate_skill_state",
            sa.Column("id", sa.String(length=36), primary_key=True),
            sa.Column(
                "profile_id",
                sa.String(length=36),
                sa.ForeignKey("profiles.id", ondelete="CASCADE"),
                nullable=False,
                unique=True,
            ),
            sa.Column(
                "user_id",
                sa.String(length=36),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("current_tier", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("completed_sessions", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("dimension_mastery", sa.JSON(), nullable=True),
            sa.Column("unresolved_weaknesses", sa.Text(), nullable=True),
            sa.Column("topic_performance", sa.JSON(), nullable=True),
            sa.Column("updated_at", sa.DateTime(), nullable=True),
        )

    if "asked_question_history" not in existing_tables:
        op.create_table(
            "asked_question_history",
            sa.Column("id", sa.String(length=36), primary_key=True),
            sa.Column(
                "profile_id",
                sa.String(length=36),
                sa.ForeignKey("profiles.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "interview_id",
                sa.String(length=36),
                sa.ForeignKey("interviews.id", ondelete="CASCADE"),
                nullable=True,
            ),
            sa.Column("question_id", sa.String(length=64), nullable=True),
            sa.Column("category", sa.String(length=64), nullable=True),
            sa.Column("question_summary", sa.Text(), nullable=True),
            sa.Column("asked_at", sa.DateTime(), nullable=True),
        )
        op.create_index(
            "ix_asked_question_history_profile_id",
            "asked_question_history",
            ["profile_id"],
        )

    if "drill_attempts" not in existing_tables:
        op.create_table(
            "drill_attempts",
            sa.Column("id", sa.String(length=36), primary_key=True),
            sa.Column(
                "user_id",
                sa.String(length=36),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "profile_id",
                sa.String(length=36),
                sa.ForeignKey("profiles.id", ondelete="CASCADE"),
                nullable=True,
            ),
            sa.Column("drill_type", sa.String(length=32), nullable=False),
            sa.Column("prompt_text", sa.Text(), nullable=True),
            sa.Column("transcript", sa.Text(), nullable=True),
            sa.Column("speech_metrics", sa.JSON(), nullable=True),
            sa.Column("evaluation", sa.Text(), nullable=True),
            sa.Column("score", sa.Float(), nullable=True),
            sa.Column("created_at", sa.DateTime(), nullable=True),
        )
        op.create_index("ix_drill_attempts_user_id", "drill_attempts", ["user_id"])


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    existing_tables = set(inspector.get_table_names())

    if "drill_attempts" in existing_tables:
        op.drop_table("drill_attempts")
    if "asked_question_history" in existing_tables:
        op.drop_table("asked_question_history")
    if "candidate_skill_state" in existing_tables:
        op.drop_table("candidate_skill_state")
